import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { projectUsesRender3D, scanProjectSourceFiles } from './utils.js';

/**
 * Draco decoder version matching `@pixi/3d`'s `dracoDecoderUrls`.
 */
export const DRACO_VERSION = '1.5.7' as const;

/**
 * Required self-hosted Draco decoder files.
 */
export const DRACO_REQUIRED_FILES = [
  'draco_wasm_wrapper.js',
  'draco_decoder.wasm',
] as const;

export type DracoFileName = (typeof DRACO_REQUIRED_FILES)[number];

/**
 * Upstream Google CDN URLs matching `@pixi/3d` (`dracoDecoderUrls`).
 */
export const DRACO_DECODER_URLS: Readonly<Record<DracoFileName, string>> = {
  'draco_wasm_wrapper.js': `https://www.gstatic.com/draco/versioned/decoders/${DRACO_VERSION}/draco_wasm_wrapper.js`,
  'draco_decoder.wasm': `https://www.gstatic.com/draco/versioned/decoders/${DRACO_VERSION}/draco_decoder.wasm`,
};

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d] as const;
const DRACO_GLTF_MARKER = Buffer.from('KHR_draco_mesh_compression', 'ascii');
const DRACO_CODE_PATTERN = /\b(?:dracoDecoderPath|setDracoDecoderPath)\b/;
const IGNORED_SCAN_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-web', 'release']);

function hasDracoCompressedModels(projectDir: string): boolean {
  const dirs = [
    path.resolve(projectDir, 'public'),
    path.resolve(projectDir, 'src'),
  ];

  const scanDir = (dir: string, depth: number): boolean => {
    if (depth > 8 || !existsSync(dir)) {
      return false;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (IGNORED_SCAN_DIRS.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (scanDir(fullPath, depth + 1)) {
          return true;
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (ext === '.glb' || ext === '.gltf') {
        try {
          if (readFileSync(fullPath).includes(DRACO_GLTF_MARKER)) {
            return true;
          }
        } catch {
          // Ignore unreadable model file.
        }
      }
    }
    return false;
  };

  return dirs.some((dir) => scanDir(dir, 0));
}

/**
 * Returns `true` when the project uses 3D rendering (`brought/render3d` / `@pixi/3d`),
 * references `dracoDecoderPath` / `setDracoDecoderPath`, or contains Draco-compressed
 * `.glb`/`.gltf` assets. Pure 2D games return `false` so `brought draco --check` does
 * not nag or fail them unnecessarily.
 */
export function detectProjectDracoRequired(projectDir: string): boolean {
  const resolved = path.resolve(projectDir);
  if (projectUsesRender3D(resolved)) {
    return true;
  }
  if (scanProjectSourceFiles(resolved, DRACO_CODE_PATTERN, ['src'])) {
    return true;
  }
  return hasDracoCompressedModels(resolved);
}

export interface DracoCheckResult {
  readonly ok: boolean;
  readonly targetDir: string;
  readonly present: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}

export interface InstallDracoOptions {
  /** Game project directory. Defaults to `process.cwd()`. */
  readonly dir?: string;
  /** Destination directory relative to `dir` (or absolute). Defaults to `'public/draco'`. */
  readonly outDir?: string;
  /** Offline source directory containing pre-downloaded Draco 1.5.7 decoder files. */
  readonly from?: string;
  /** CI verification mode: check files without modifying disk. */
  readonly check?: boolean;
  /** Overwrite existing valid decoder files. Defaults to `false`. */
  readonly force?: boolean;
  /** Injectable fetch implementation for unit testing downloads. */
  readonly fetchImpl?: typeof fetch;
}

export interface InstallDracoResult {
  readonly ok: boolean;
  readonly mode: 'check' | 'copy' | 'download' | 'already-installed' | 'not-required';
  readonly required?: boolean;
  readonly targetDir: string;
  readonly files: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}

function isValidWasmBinary(filePath: string): boolean {
  try {
    const stat = statSync(filePath);
    if (stat.size < 8) {
      return false;
    }
    const buf = readFileSync(filePath);
    return (
      buf[0] === WASM_MAGIC[0] &&
      buf[1] === WASM_MAGIC[1] &&
      buf[2] === WASM_MAGIC[2] &&
      buf[3] === WASM_MAGIC[3]
    );
  } catch {
    return false;
  }
}

function isValidDracoFile(filePath: string, fileName: DracoFileName): boolean {
  if (!existsSync(filePath)) {
    return false;
  }
  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      return false;
    }
  } catch {
    return false;
  }
  if (fileName.endsWith('.wasm')) {
    return isValidWasmBinary(filePath);
  }
  return true;
}

/**
 * Verifies that self-hosted Draco 1.5.7 decoder files exist and are valid in `targetDir`.
 */
export function checkDracoDecoders(targetDir: string): DracoCheckResult {
  const resolvedDir = path.resolve(targetDir);
  const present: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];

  for (const fileName of DRACO_REQUIRED_FILES) {
    const fullPath = path.join(resolvedDir, fileName);
    if (!existsSync(fullPath)) {
      missing.push(fileName);
      continue;
    }
    if (!isValidDracoFile(fullPath, fileName)) {
      invalid.push(fileName);
      continue;
    }
    present.push(fileName);
  }

  return {
    ok: missing.length === 0 && invalid.length === 0,
    targetDir: resolvedDir,
    present,
    missing,
    invalid,
  };
}

/**
 * Checks, offline-copies (`--from`), or downloads self-hosted Draco 1.5.7 decoders
 * into `<dir>/public/draco/`.
 */
export async function installDracoDecoders(
  options: InstallDracoOptions = {},
): Promise<InstallDracoResult> {
  const projectDir = path.resolve(options.dir ?? process.cwd());
  const targetDir = path.resolve(projectDir, options.outDir ?? path.join('public', 'draco'));

  if (options.check) {
    const checked = checkDracoDecoders(targetDir);
    if (checked.invalid.length > 0) {
      return {
        ok: false,
        mode: 'check',
        required: true,
        targetDir,
        files: checked.present,
        missing: checked.missing,
        invalid: checked.invalid,
      };
    }

    const required = detectProjectDracoRequired(projectDir);
    if (checked.ok) {
      return {
        ok: true,
        mode: 'check',
        required,
        targetDir,
        files: checked.present,
        missing: [],
        invalid: [],
      };
    }

    const hasProjectManifest =
      existsSync(path.join(projectDir, 'package.json')) ||
      existsSync(path.join(projectDir, 'src'));
    if (hasProjectManifest && !required && !options.force) {
      return {
        ok: true,
        mode: 'not-required',
        required: false,
        targetDir,
        files: [],
        missing: [],
        invalid: [],
      };
    }

    return {
      ok: false,
      mode: 'check',
      required: true,
      targetDir,
      files: checked.present,
      missing: checked.missing,
      invalid: checked.invalid,
    };
  }

  const existing = checkDracoDecoders(targetDir);
  if (existing.ok && !options.force && !options.from) {
    return {
      ok: true,
      mode: 'already-installed',
      targetDir,
      files: existing.present,
      missing: [],
      invalid: [],
    };
  }

  if (options.from) {
    const sourceDir = path.resolve(options.from);
    if (!existsSync(sourceDir)) {
      throw new Error(`Draco --from directory does not exist: ${sourceDir}`);
    }
    const sourceCheck = checkDracoDecoders(sourceDir);
    if (!sourceCheck.ok) {
      const problems: string[] = [];
      if (sourceCheck.missing.length > 0) {
        problems.push(`missing: ${sourceCheck.missing.join(', ')}`);
      }
      if (sourceCheck.invalid.length > 0) {
        problems.push(`invalid: ${sourceCheck.invalid.join(', ')}`);
      }
      throw new Error(`Draco --from directory "${sourceDir}" is incomplete (${problems.join('; ')}).`);
    }

    mkdirSync(targetDir, { recursive: true });
    for (const fileName of DRACO_REQUIRED_FILES) {
      const src = path.join(sourceDir, fileName);
      const dst = path.join(targetDir, fileName);
      const tmp = `${dst}.tmp.${process.pid}`;
      copyFileSync(src, tmp);
      renameSync(tmp, dst);
    }

    return {
      ok: true,
      mode: 'copy',
      targetDir,
      files: [...DRACO_REQUIRED_FILES],
      missing: [],
      invalid: [],
    };
  }

  // Online download mode using official Draco 1.5.7 CDN URLs matching `@pixi/3d`.
  const fetcher = options.fetchImpl ?? fetch;
  mkdirSync(targetDir, { recursive: true });

  for (const fileName of DRACO_REQUIRED_FILES) {
    const url = DRACO_DECODER_URLS[fileName];
    const response = await fetcher(url);
    if (!response.ok) {
      throw new Error(
        `Failed to download ${fileName} from ${url} (HTTP ${response.status} ${response.statusText}).`,
      );
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const dst = path.join(targetDir, fileName);
    const tmp = `${dst}.tmp.${process.pid}`;
    try {
      writeFileSync(tmp, bytes);
      if (!isValidDracoFile(tmp, fileName)) {
        throw new Error(`Downloaded ${fileName} failed integrity validation.`);
      }
      renameSync(tmp, dst);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }

  return {
    ok: true,
    mode: 'download',
    targetDir,
    files: [...DRACO_REQUIRED_FILES],
    missing: [],
    invalid: [],
  };
}

export async function runDracoCommand(options: InstallDracoOptions = {}): Promise<number> {
  const result = await installDracoDecoders(options);
  if (result.mode === 'not-required') {
    console.log(
      `[brought] Skipping Draco ${DRACO_VERSION} check: no 3D (brought/render3d) or Draco assets detected.`,
    );
    return 0;
  }
  if (result.mode === 'check') {
    if (result.ok) {
      console.log(
        `[brought] Self-hosted Draco ${DRACO_VERSION} decoders verified in ${result.targetDir} (${result.files.join(', ')}).`,
      );
      return 0;
    }
    const parts: string[] = [];
    if (result.missing.length > 0) {
      parts.push(`missing: ${result.missing.join(', ')}`);
    }
    if (result.invalid.length > 0) {
      parts.push(`invalid: ${result.invalid.join(', ')}`);
    }
    console.error(
      `[brought] Self-hosted Draco ${DRACO_VERSION} check failed in ${result.targetDir} (${parts.join('; ')}).`,
    );
    console.error('          Run "brought draco" or "brought draco --from <dir>" to install them.');
    return 1;
  }

  if (result.mode === 'already-installed') {
    console.log(
      `[brought] Draco ${DRACO_VERSION} decoders already present in ${result.targetDir} (pass --force to reinstall).`,
    );
    return 0;
  }

  const verb = result.mode === 'copy' ? 'Copied' : 'Installed';
  console.log(
    `[brought] ${verb} self-hosted Draco ${DRACO_VERSION} decoders into ${result.targetDir} (${result.files.join(', ')}).`,
  );
  return 0;
}
