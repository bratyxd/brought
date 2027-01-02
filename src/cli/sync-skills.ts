import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';
import {
  hasDeclaredDependency,
  projectUsesRender3D,
  readJsonFile,
  resolveOwnBroughtRoot,
  resolvePackageDir,
  safeRealpath,
  type PackageManifest,
} from './utils.js';

/**
 * Known default Ritmo skills shipped by `@typeonce/ritmo` (discovered dynamically when installed).
 */
export const DEFAULT_RITMO_SKILLS = [
  'ritmo',
  'ritmo-prototype',
  'ritmo-onboarding',
  'ritmo-polish',
  'ritmo-pixel-art',
  'ritmo-sounds',
  'ritmo-music',
  'ritmo-fx',
] as const;

export interface SkillSpec {
  readonly name: string;
  readonly packageName: string;
  readonly sourceDir: string | null;
}

export type SkillLinkAction =
  | 'linked'
  | 'updated'
  | 'unchanged'
  | 'missing'
  | 'skipped-copied';

export interface SkillLinkEntry {
  readonly name: string;
  readonly packageName: string;
  readonly linkPath: string;
  readonly targetPath: string | null;
  readonly action: SkillLinkAction;
}

export interface SyncSkillsOptions {
  /** Target game/workspace directory whose `.agents/skills/` folder will be synced. */
  readonly dir: string;
  /** Optional explicit path to the `brought` package root (used as fallback anchor). */
  readonly engineRoot?: string;
  /** Replace non-symlink copied directories with real links when `true`. Defaults to `false`. */
  readonly force?: boolean;
}

export interface SyncSkillsResult {
  readonly projectDir: string;
  readonly skillsRoot: string;
  readonly entries: readonly SkillLinkEntry[];
  readonly linked: readonly string[];
  readonly updated: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly skippedCopied: readonly string[];
}

function discoverRitmoSkillNames(ritmoRoot: string | null): string[] {
  if (ritmoRoot) {
    const skillsDir = path.join(ritmoRoot, 'skills');
    if (existsSync(skillsDir)) {
      try {
        const discovered = readdirSync(skillsDir)
          .filter((name) => existsSync(path.join(skillsDir, name, 'SKILL.md')))
          .sort();
        if (discovered.length > 0) {
          return discovered;
        }
      } catch {
        // Fall through to defaults.
      }
    }
  }
  return [...DEFAULT_RITMO_SKILLS];
}

/**
 * Resolves all 12 official skills (8 Ritmo + 3 PixiJS + 1 Brought) from installed packages.
 */
export function resolveExpectedSkills(
  projectDir: string,
  engineRoot?: string,
): SkillSpec[] {
  const resolvedProject = path.resolve(projectDir);
  const ownBroughtRoot = engineRoot ? safeRealpath(engineRoot) : resolveOwnBroughtRoot();
  const broughtDir =
    resolvePackageDir(resolvedProject, 'brought', [ownBroughtRoot]) ?? ownBroughtRoot;

  const fallbackAnchors = [broughtDir, ownBroughtRoot];
  const ritmoDir = resolvePackageDir(resolvedProject, '@typeonce/ritmo', fallbackAnchors);
  const pixiDir = resolvePackageDir(resolvedProject, 'pixi.js', fallbackAnchors);
  const pixi3dDir = resolvePackageDir(resolvedProject, '@pixi/3d', fallbackAnchors);
  const pixiSoundDir = resolvePackageDir(resolvedProject, '@pixi/sound', fallbackAnchors);

  const specs: SkillSpec[] = [];

  // 1. All 8 Ritmo skills from `@typeonce/ritmo/skills/*`
  for (const skillName of discoverRitmoSkillNames(ritmoDir)) {
    const candidate = ritmoDir ? path.join(ritmoDir, 'skills', skillName) : null;
    const valid = candidate !== null && existsSync(path.join(candidate, 'SKILL.md'));
    specs.push({
      name: skillName,
      packageName: '@typeonce/ritmo',
      sourceDir: valid ? safeRealpath(candidate) : null,
    });
  }

  // 2. Official PixiJS v8, optional @pixi/3d, and @pixi/sound skills.
  // `@pixi/3d` is an optional peer dependency: pure 2D games without `@pixi/3d`
  // installed or declared do not require `pixijs-3d`.
  const projectPkg = readJsonFile<PackageManifest>(path.join(resolvedProject, 'package.json'));
  const includePixi3D =
    pixi3dDir !== null ||
    hasDeclaredDependency(projectPkg, '@pixi/3d') ||
    projectUsesRender3D(resolvedProject);

  const pixiPackages: readonly { name: string; packageName: string; dir: string | null }[] = [
    { name: 'pixijs', packageName: 'pixi.js', dir: pixiDir },
    ...(includePixi3D
      ? [{ name: 'pixijs-3d', packageName: '@pixi/3d', dir: pixi3dDir }]
      : []),
    { name: 'pixijs-sound', packageName: '@pixi/sound', dir: pixiSoundDir },
  ];

  for (const pkg of pixiPackages) {
    const candidate = pkg.dir ? path.join(pkg.dir, 'skills', pkg.name) : null;
    const valid = candidate !== null && existsSync(path.join(candidate, 'SKILL.md'));
    specs.push({
      name: pkg.name,
      packageName: pkg.packageName,
      sourceDir: valid ? safeRealpath(candidate) : null,
    });
  }

  // 3. Brought's own skill (`skills/brought`)
  const broughtSkillCandidate = path.join(broughtDir, 'skills', 'brought');
  const broughtSkillValid = existsSync(path.join(broughtSkillCandidate, 'SKILL.md'));
  specs.push({
    name: 'brought',
    packageName: 'brought',
    sourceDir: broughtSkillValid ? safeRealpath(broughtSkillCandidate) : null,
  });

  return specs;
}

function createDirectoryLink(sourceDir: string, linkPath: string): void {
  const absoluteSource = path.resolve(sourceDir);
  if (process.platform === 'win32') {
    // NTFS directory junction works without Admin or Windows Developer Mode
    // and satisfies `lstatSync(link).isSymbolicLink() === true` (required by ritmo-devtools lint).
    symlinkSync(absoluteSource, linkPath, 'junction');
    return;
  }
  const relativeSource = path.relative(path.dirname(linkPath), absoluteSource);
  symlinkSync(relativeSource, linkPath, 'dir');
}

function removeExistingSymlink(linkPath: string): void {
  try {
    unlinkSync(linkPath);
  } catch {
    try {
      rmdirSync(linkPath);
    } catch {
      rmSync(linkPath, { recursive: true, force: true });
    }
  }
}

/**
 * Links all installed Ritmo (8), PixiJS (3), and Brought (1) agent skills into
 * `<dir>/.agents/skills/<name>` using NTFS directory junctions on Windows and
 * directory symlinks on POSIX. Never copies files; repairs broken or stale links cleanly.
 */
export function syncSkills(options: SyncSkillsOptions): SyncSkillsResult {
  const projectDir = path.resolve(options.dir);
  const skillsRoot = path.join(projectDir, '.agents', 'skills');
  mkdirSync(skillsRoot, { recursive: true });

  const specs = resolveExpectedSkills(projectDir, options.engineRoot);
  const entries: SkillLinkEntry[] = [];
  const linked: string[] = [];
  const updated: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const skippedCopied: string[] = [];

  for (const spec of specs) {
    const linkPath = path.join(skillsRoot, spec.name);

    if (spec.sourceDir === null) {
      missing.push(spec.name);
      entries.push({
        name: spec.name,
        packageName: spec.packageName,
        linkPath,
        targetPath: null,
        action: 'missing',
      });
      continue;
    }

    const expectedRealTarget = safeRealpath(spec.sourceDir);
    let existingStat: ReturnType<typeof lstatSync> | null = null;
    try {
      existingStat = lstatSync(linkPath);
    } catch {
      existingStat = null;
    }

    if (existingStat !== null) {
      if (existingStat.isSymbolicLink()) {
        let currentRealTarget: string | null = null;
        try {
          currentRealTarget = realpathSync(linkPath);
        } catch {
          currentRealTarget = null;
        }

        const sameTarget =
          currentRealTarget !== null &&
          (process.platform === 'win32'
            ? currentRealTarget.toLowerCase() === expectedRealTarget.toLowerCase()
            : currentRealTarget === expectedRealTarget);

        if (sameTarget) {
          unchanged.push(spec.name);
          entries.push({
            name: spec.name,
            packageName: spec.packageName,
            linkPath,
            targetPath: expectedRealTarget,
            action: 'unchanged',
          });
          continue;
        }

        // Stale or broken link: remove and re-link.
        removeExistingSymlink(linkPath);
        createDirectoryLink(expectedRealTarget, linkPath);
        updated.push(spec.name);
        entries.push({
          name: spec.name,
          packageName: spec.packageName,
          linkPath,
          targetPath: expectedRealTarget,
          action: 'updated',
        });
        continue;
      }

      // Existing non-symlink file or copied directory.
      if (!options.force) {
        skippedCopied.push(spec.name);
        entries.push({
          name: spec.name,
          packageName: spec.packageName,
          linkPath,
          targetPath: expectedRealTarget,
          action: 'skipped-copied',
        });
        continue;
      }

      rmSync(linkPath, { recursive: true, force: true });
      createDirectoryLink(expectedRealTarget, linkPath);
      updated.push(spec.name);
      entries.push({
        name: spec.name,
        packageName: spec.packageName,
        linkPath,
        targetPath: expectedRealTarget,
        action: 'updated',
      });
      continue;
    }

    createDirectoryLink(expectedRealTarget, linkPath);
    linked.push(spec.name);
    entries.push({
      name: spec.name,
      packageName: spec.packageName,
      linkPath,
      targetPath: expectedRealTarget,
      action: 'linked',
    });
  }

  return {
    projectDir,
    skillsRoot,
    entries,
    linked,
    updated,
    unchanged,
    missing,
    skippedCopied,
  };
}

export function runSyncSkillsCommand(options: SyncSkillsOptions): number {
  const result = syncSkills(options);
  console.log(`[brought] Synced agent skills into ${result.skillsRoot}`);
  for (const entry of result.entries) {
    const label =
      entry.action === 'linked'
        ? 'LINKED'
        : entry.action === 'updated'
          ? 'UPDATED'
          : entry.action === 'unchanged'
            ? 'OK'
            : entry.action === 'skipped-copied'
              ? 'SKIPPED (copied dir; re-run with --force)'
              : 'MISSING';
    console.log(`  [${label}] ${entry.name} (${entry.packageName})`);
  }

  if (result.skippedCopied.length > 0) {
    console.warn(
      `[brought] ${result.skippedCopied.length} skill(s) are copied directories instead of links. Re-run with --force to replace them with live links.`,
    );
  }
  if (result.missing.length > 0) {
    console.warn(
      `[brought] ${result.missing.length} skill(s) could not be resolved (${result.missing.join(', ')}). Run "pnpm install" first.`,
    );
    return 1;
  }

  const totalActive = result.linked.length + result.updated.length + result.unchanged.length;
  console.log(
    `[brought] ${totalActive}/${result.entries.length} skills active (${result.linked.length} linked, ${result.updated.length} updated, ${result.unchanged.length} unchanged).`,
  );
  return 0;
}
