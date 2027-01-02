import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { syncSkills } from './sync-skills.js';
import {
  BROUGHT_PACKAGE_VERSION,
  getBroughtPinnedVersions,
  getBroughtReleaseTarballUrl,
  toSlug,
  toTitle,
} from './utils.js';

export { BROUGHT_PACKAGE_VERSION, getBroughtReleaseTarballUrl } from './utils.js';

export type BroughtTemplate = '2d' | '3d' | 'mixed';
export type BroughtPhysicsOption = false | '2d' | '3d' | 'both';

export interface CreateGameOptions {
  /** Target directory to scaffold the new game into. */
  readonly dir: string;
  /**
   * Project template: `'2d'` (default — lean 2D with zero `@pixi/3d`), `'3d'`, or
   * `'mixed'` (2D + 3D via opt-in `brought/render3d`). Defaults to `'2d'`.
   */
  readonly template?: BroughtTemplate;
  /**
   * Dependency specifier for `brought`. Defaults to the GitHub Release `.tgz` tarball URL
   * (e.g. `https://github.com/bratyxd/brought/releases/download/v0.3.0/brought-0.3.0.tgz`);
   * pass `file:../../../../engines/brought` for temporary local engine dev or any semver/URL.
   */
  readonly engine?: string;
  /** Human-readable game title. Defaults to title-cased directory name. */
  readonly name?: string;
  /** Overwrite existing files if target directory already exists. Defaults to `false`. */
  readonly force?: boolean;
  /**
   * Include starter Rapier `-compat` physics module (`'2d' | '3d' | 'both'`, or `true`
   * to match the selected template) and only the matching optional peer dependency.
   */
  readonly physics?: boolean | '2d' | '3d' | 'both';
  /** Include starter procedural + `@pixi/sound` audio helper module (`src/view/audio.ts`). */
  readonly audio?: boolean;
  /** Include starter `@typeonce/ritmo-netcode` rollback setup & `assertRollbackDeterminism` test. */
  readonly netcode?: boolean;
  /** Opt-in unified structured logging & diagnostic bundle wiring (`brought/logging`). */
  readonly logging?: boolean;
  /** Opt-in 3-lane crash-safe save wiring (`brought/save`). */
  readonly save?: boolean;
  /** Opt-in Steamworks SDK wiring (`brought/steam`, enabled `steam` config, optional `steamworks.js`). */
  readonly steam?: boolean;
  /** Lean Web-only project (omits Electron devDependencies, desktop scripts, and `electron-builder.yml`). */
  readonly webOnly?: boolean;
}

export interface CreateGameResult {
  readonly projectDir: string;
  readonly slug: string;
  readonly title: string;
  readonly template: BroughtTemplate;
  readonly features: {
    readonly physics: BroughtPhysicsOption;
    readonly audio: boolean;
    readonly netcode: boolean;
    readonly logging: boolean;
    readonly save: boolean;
    readonly steam: boolean;
    readonly webOnly: boolean;
  };
  readonly files: readonly string[];
}

/**
 * Deterministic Ritmo save-schema fingerprints for each starter template's initial schema.
 * Verified via `ritmo-devtools lint src/lint.ts` so every scaffolded project passes
 * `save-schema-unpinned` on the very first run!
 */
export const TEMPLATE_SAVE_FINGERPRINTS: Readonly<Record<BroughtTemplate, string>> = {
  '2d': '76c94b182c4c7df5',
  '3d': 'b54381e9f572d03c',
  mixed: '7beae17a81be2178',
};

function resolvePhysicsOption(
  physics: CreateGameOptions['physics'],
  template: BroughtTemplate,
): BroughtPhysicsOption {
  if (!physics) {
    return false;
  }
  if (physics === true) {
    return template === '3d' ? '3d' : template === 'mixed' ? 'both' : '2d';
  }
  return physics;
}

/**
 * All 22 `@typeonce/oxlint-plugin-ritmo` rules split by scope (matching `ruleScopes` in
 * `@typeonce/oxlint-plugin-ritmo@0.30.0`), written flat with NO `"extends"` so
 * `ritmo-devtools lint` verifies simulation coverage cleanly.
 */
export function buildOxlintConfig(): Record<string, unknown> {
  return {
    $schema: './node_modules/oxlint/configuration_schema.json',
    jsPlugins: ['@typeonce/oxlint-plugin-ritmo'],
    ignorePatterns: ['dist-web', 'release', 'node_modules'],
    rules: {
      'ritmo/handle-runtime-result': 'error',
      'ritmo/prefix-descriptor-and-system-names': 'error',
      'ritmo/no-duplicate-name': 'error',
      'ritmo/no-state-spread': 'error',
      'ritmo/no-kept-query-values': 'error',
      'ritmo/no-batch-count-as-entity-count': 'error',
      'ritmo/no-row-index-past-count': 'error',
      'ritmo/no-runtime-call-in-system': 'error',
      'ritmo/no-object-values-on-input-snapshot': 'error',
      'ritmo/use-keyboard-for-game-keys': 'error',
    },
    overrides: [
      {
        files: ['src/sim/**'],
        rules: {
          'ritmo/use-clock-for-time': 'error',
          'ritmo/use-random-for-randomness': 'error',
          'ritmo/use-ops-for-math': 'error',
          'ritmo/keep-simulation-headless': [
            'error',
            {
              packages: [
                'brought/render',
                'brought/render3d',
                'brought/audio',
                'brought/electron',
                'brought/steam',
                'brought/logging',
                'brought/save',
                'pixi.js',
                '@pixi/3d',
                '@pixi/sound',
              ],
            },
          ],
          'ritmo/no-infinity-in-simulation-data': 'error',
          'ritmo/no-float-timers': 'error',
          'ritmo/no-brand-cast': 'error',
          'ritmo/no-locale-in-simulation': 'error',
          'ritmo/no-module-state-in-simulation': 'error',
          'ritmo/no-mutate-after-write': 'error',
          'ritmo/no-rows-in-system': 'error',
          'ritmo/check-stream-lagged': 'error',
        },
      },
    ],
  };
}

function buildPackageJson(
  slug: string,
  title: string,
  template: BroughtTemplate,
  engineSpec: string | undefined,
  features: CreateGameResult['features'],
): Record<string, unknown> {
  const v = getBroughtPinnedVersions();
  const has3D = template === '3d' || template === 'mixed';
  const hasRapier2D = features.physics === '2d' || features.physics === 'both';
  const hasRapier3D = features.physics === '3d' || features.physics === 'both';

  const dependencies: Record<string, string> = {
    ...(hasRapier2D ? { '@dimforge/rapier2d-compat': v.rapier2d } : {}),
    ...(hasRapier3D ? { '@dimforge/rapier3d-compat': v.rapier3d } : {}),
    ...(has3D ? { '@pixi/3d': v.pixi3d } : {}),
    '@typeonce/ritmo': v.ritmo,
    '@typeonce/ritmo-browser': v.ritmo,
    ...(features.netcode ? { '@typeonce/ritmo-netcode': v.ritmo } : {}),
    brought: engineSpec ?? getBroughtReleaseTarballUrl(v.brought),
    zod: v.zod,
  };

  const scripts: Record<string, string> = {
    prepare: 'brought sync-skills',
    dev: 'brought dev',
    ...(features.webOnly ? {} : { 'dev:desktop': 'brought dev --desktop' }),
    preview: 'brought preview',
    clean: 'brought clean',
    build: 'brought build',
    'build:web': 'brought build --web --zip',
    ...(features.webOnly
      ? {}
      : {
          'build:steam': 'brought build --steam',
          'build:desktop': 'brought build --desktop',
          'build:desktop:unpack': 'brought build --desktop --unpack',
        }),
    'sync-skills': 'brought sync-skills',
    doctor: 'brought doctor',
    typecheck: 'tsc --noEmit',
    lint: 'oxlint --type-aware',
    'lint:ritmo': 'ritmo-devtools lint src/lint.ts',
    test: 'vitest run',
    'test:browser': 'vitest run --config vitest.browser.config.ts',
    ...(features.webOnly ? {} : { 'test:smoke': 'brought dev --desktop --smoke 3000' }),
    check: 'pnpm run typecheck && pnpm run lint && pnpm run lint:ritmo && pnpm run test',
  };

  const devDependencies: Record<string, string> = {
    '@typeonce/oxlint-plugin-ritmo': v.ritmo,
    '@typeonce/ritmo-devtools': v.ritmo,
    '@typeonce/ritmo-tools': v.ritmoTools,
    '@types/node': v.typesNode,
    '@types/web': v.typesWeb,
    '@vitest/browser-playwright': v.vitestBrowserPlaywright,
    ...(features.webOnly
      ? {}
      : {
          electron: v.electron,
          'electron-builder': v.electronBuilder,
        }),
    oxlint: v.oxlint,
    'oxlint-tsgolint': v.oxlintTsgolint,
    playwright: v.playwright,
    typescript: v.typescript,
    vite: v.vite,
    vitest: v.vitest,
  };

  return {
    name: slug,
    version: '0.1.0',
    description: `${title} — deterministic ECS game powered by Brought`,
    private: true,
    type: 'module',
    ...(features.webOnly ? {} : { main: 'node_modules/brought/dist/electron/main.js' }),
    engines: {
      node: '>=22.19.0',
    },
    scripts,
    dependencies,
    ...(features.steam
      ? {
          optionalDependencies: {
            'steamworks.js': v.steamworks,
          },
        }
      : {}),
    devDependencies,
  };
}

function buildTsConfig(): Record<string, unknown> {
  return {
    compilerOptions: {
      target: 'ES2024',
      module: 'ESNext',
      moduleResolution: 'bundler',
      lib: ['ESNext'],
      types: ['@types/web', 'node', 'vite/client'],
      strict: true,
      noErrorTruncation: false,
      noImplicitOverride: true,
      noFallthroughCasesInSwitch: true,
      noUncheckedSideEffectImports: true,
      allowImportingTsExtensions: true,
      verbatimModuleSyntax: true,
      isolatedModules: true,
      resolveJsonModule: true,
      esModuleInterop: true,
      skipLibCheck: true,
      noEmit: true,
    },
    include: ['src/**/*.ts', 'tests/**/*.ts', '*.config.ts'],
    exclude: ['dist-web', 'release', 'node_modules'],
  };
}

function buildBroughtConfig(
  slug: string,
  title: string,
  features: CreateGameResult['features'],
): Record<string, unknown> {
  return {
    $schema: './node_modules/brought/brought.config.schema.json',
    id: slug,
    name: title,
    version: '0.1.0',
    targetFps: 60,
    renderer: {
      preference: ['webgpu', 'webgl'],
      webgpuRequiredOnDesktop: false,
      requireWebGpu: false,
      antialias: true,
      autoDensity: true,
      backgroundColor: '#0b1020',
      powerPreference: 'high-performance',
    },
    ...(features.webOnly
      ? {}
      : {
          desktop: {
            title,
            appId: `com.brought.${slug}`,
            windowMode: 'borderless',
            width: 1280,
            height: 720,
            minWidth: 640,
            minHeight: 360,
            resizable: true,
            backgroundColor: '#0b1020',
            toggleFullscreenKey: 'F11',
            crossOriginIsolated: false,
            webgpuRequiredOnDesktop: false,
            webgpuUnsafe: false,
            scheme: 'brought',
            distWebDir: 'dist-web',
            backgroundThrottling: true,
            allowedPermissions: ['fullscreen', 'pointerLock'],
            persistWindowState: true,
            singleInstance: true,
          },
          steam: {
            enabled: features.steam,
            ...(features.steam ? { appId: 480 } : {}),
            restartAppIfNecessary: false,
            cloudSaves: features.steam && features.save,
            steamIdScopedStorage: true,
            overlaySafe: true,
          },
        }),
    web: {
      base: './',
      outDir: 'dist-web',
    },
    ...(features.logging
      ? {
          logging: {
            level: 'info',
            maxEntries: 2000,
            maxFileLines: 10000,
            crashLogMaxLines: 2000,
            redact: true,
          },
        }
      : {}),
    ...(features.save
      ? {
          save: {
            namespace: slug,
            defaultCompression: 'gzip',
            backupOnWrite: true,
          },
        }
      : {}),
  };
}

function buildElectronBuilderYml(
  slug: string,
  title: string,
  steam: boolean = false,
): string {
  const steamAsarUnpack = steam
    ? `asarUnpack:\n  - node_modules/steamworks.js/**/*\n`
    : '';
  const steamFiles = steam ? `  - node_modules/steamworks.js/**/*\n` : '';
  return `appId: com.brought.${slug}
productName: ${JSON.stringify(title)}
artifactName: "\${productName}-\${version}-\${os}-\${arch}.\${ext}"
directories:
  output: release
asar: true
${steamAsarUnpack}files:
  - dist-web/**/*
  - brought.config.json
  - package.json
  - "!steam_appid.txt"
  - "!dist-web/steam_appid.txt"
  - "!src/**/*"
  - "!tests/**/*"
  - "!.agents/**/*"
  - "!node_modules/**/*"
  - node_modules/brought/package.json
  - node_modules/brought/dist/electron/**/*.js
  - node_modules/brought/dist/electron/**/*.cjs
  - "!node_modules/brought/dist/electron/index.js"
  - "!node_modules/brought/dist/electron/**/*.d.ts"
  - "!node_modules/brought/dist/electron/**/*.d.cts"
  - "!node_modules/brought/dist/electron/**/*.map"
${steamFiles}win:
  target:
    - nsis
    - zip
nsis:
  oneClick: false
  allowToChangeInstallationDirectory: true
  createDesktopShortcut: true
  createStartMenuShortcut: true
mac:
  category: public.app-category.games
  hardenedRuntime: true
  target:
    - dmg
    - zip
linux:
  category: Game
  target:
    - AppImage
    - tar.gz
`;
}

function buildSimSchema(template: BroughtTemplate): string {
  const has2D = template === '2d' || template === 'mixed';
  const has3D = template === '3d' || template === 'mixed';

  const coreImports: string[] = [
    'Controls',
    'createBroughtClock',
    'Descriptor',
    'Gamepad',
    'InputCapture',
    'Keyboard',
    'Schema',
    'z',
    'type AudioService',
  ];
  if (has2D) {
    coreImports.push('createTransform2DFragment');
  }
  if (has3D) {
    coreImports.push('createTransform3DFragment');
  }

  const fragmentDecls: string[] = [];
  const componentDecls: string[] = [
    `export const Actor = Descriptor.ConstructedComponent(`,
    `  z.object({ label: z.string() }),`,
    `)('Game/Actor');`,
  ];
  const componentKeys = ['Actor'];
  const bindArgs: string[] = [];

  if (has2D) {
    fragmentDecls.push(`export const transform2D = createTransform2DFragment('Game');`);
    bindArgs.push('transform2D');
    componentDecls.push(
      '',
      `export const Renderable2D = Descriptor.ConstructedComponent(`,
      `  z.object({ kind: z.enum(['beacon-2d']) }),`,
      `)('Game/Renderable2D');`,
      '',
      `export const Orbit2D = Descriptor.ConstructedComponent(`,
      `  z.object({`,
      `    centerX: z.number(),`,
      `    centerY: z.number(),`,
      `    radius: z.number().min(0),`,
      `    speed: z.number(),`,
      `    phase: z.number(),`,
      `  }),`,
      `)('Game/Orbit2D');`,
    );
    componentKeys.push('Renderable2D', 'Orbit2D');
  }

  if (has3D) {
    fragmentDecls.push(`export const transform3D = createTransform3DFragment('Game');`);
    bindArgs.push('transform3D');
    componentDecls.push(
      '',
      `export const Renderable3D = Descriptor.ConstructedComponent(`,
      `  z.object({ kind: z.enum(['beacon-3d']) }),`,
      `)('Game/Renderable3D');`,
      '',
      `export const Orbit3D = Descriptor.ConstructedComponent(`,
      `  z.object({`,
      `    radius: z.number().min(0),`,
      `    speed: z.number(),`,
      `    phase: z.number(),`,
      `  }),`,
      `)('Game/Orbit3D');`,
    );
    componentKeys.push('Renderable3D', 'Orbit3D');
  }

  const bindSpread = bindArgs.length > 0 ? `${bindArgs.join(', ')}, ` : '';

  return `import {
  ${coreImports.sort().join(',\n  ')},
} from 'brought/core';

export const DEFAULT_TARGET_FPS = 60 as const;

export const Actions = Controls.actions({
  buttons: ['pulse'],
  vectors: ['move'],
});

export const keyBindings = {
  move: Keyboard.vector({
    up: ['ArrowUp', 'w'],
    down: ['ArrowDown', 's'],
    left: ['ArrowLeft', 'a'],
    right: ['ArrowRight', 'd'],
  }),
  pulse: [' '],
} as const;

export const padBindings = {
  move: Gamepad.vector({
    stick: 'left',
    up: ['dpadUp'],
    down: ['dpadDown'],
    left: ['dpadLeft'],
    right: ['dpadRight'],
  }),
  pulse: ['south'],
} as const;

export function makeControls(devices: {
  readonly keyboard: Keyboard.Actions<typeof keyBindings>;
  readonly gamepad: Gamepad.Actions<typeof padBindings>;
}) {
  return Actions.merge(devices);
}

export function createIdleControlsSnapshot() {
  return Actions.idle({
    keyboard: Keyboard.idle(keyBindings),
    gamepad: Gamepad.idle(padBindings),
  });
}

export const ControlsInput = Descriptor.Service<
  InputCapture.SourceOf<ReturnType<typeof makeControls>>
>()('Game/Controls');

export const Audio = Descriptor.Service<AudioService>()('Game/Audio');

export const Input = Descriptor.TransientResource<
  InputCapture.SnapshotOf<typeof ControlsInput>
>()('Game/Input');

export const TickCount = Descriptor.ConstructedResource(z.int().min(0))('Game/TickCount');
export const Offset = Descriptor.ConstructedResource(
  z.object({ x: z.number(), y: z.number() }),
)('Game/Offset');

export const SfxEvent = Descriptor.Event<{ readonly cue: string }>()('Game/SfxEvent');

${fragmentDecls.join('\n')}

${componentDecls.join('\n')}

export const Root = Schema.defineRoot('Game');

export function createGameClock(targetFps: number = DEFAULT_TARGET_FPS) {
  return createBroughtClock(targetFps, 'Game/Time');
}

export type GameClock = ReturnType<typeof createGameClock>;

export function bindGame(clock: GameClock) {
  const coreFragment = Schema.fragment({
    components: {
      ${componentKeys.join(',\n      ')},
    },
    resources: {
      Time: clock.Time,
      TickCount,
      Offset,
      Input,
    },
    events: {
      SfxEvent,
    },
  });
  return Schema.bind(${bindSpread}coreFragment, Root);
}

export type BoundGame = ReturnType<typeof bindGame>;
type SchemaOf = BoundGame['schema'];
export interface GameSchema extends SchemaOf {}
`;
}

function buildSimSystems(template: BroughtTemplate): string {
  const has2D = template === '2d' || template === 'mixed';
  const has3D = template === '3d' || template === 'mixed';

  const coreImports: string[] = ['Clock', 'Command', 'InputCapture', 'Ops'];
  if (has3D) {
    coreImports.push('quatFromAxisAngle');
  }

  const schemaImports: string[] = [
    'Actor',
    'ControlsInput',
    'Input',
    'Offset',
    'SfxEvent',
    'TickCount',
    'type BoundGame',
    'type GameClock',
  ];
  if (has2D) {
    schemaImports.push('Orbit2D', 'Renderable2D', 'transform2D');
  }
  if (has3D) {
    schemaImports.push('Orbit3D', 'Renderable3D', 'transform3D');
  }

  const spawnComponents: string[] = ['Actor'];
  const spawnCalls: string[] = [];

  if (has2D) {
    spawnComponents.push(
      'Renderable2D',
      'transform2D.Transform',
      'transform2D.PreviousTransform',
      'Orbit2D',
    );
    spawnCalls.push(
      `      const initial2D = { x: 140, y: 0, rotation: 0, scaleX: 1, scaleY: 1 };`,
      `      commands.spawn(`,
      `        Game.Command.spawn(`,
      `          [Actor, { label: 'beacon-2d' }],`,
      `          [Renderable2D, { kind: 'beacon-2d' }],`,
      `          [transform2D.Transform, initial2D],`,
      `          [transform2D.PreviousTransform, initial2D],`,
      `          [Orbit2D, { centerX: 0, centerY: 0, radius: 140, speed: 1.5, phase: 0 }],`,
      `        ),`,
      `      );`,
    );
  }

  if (has3D) {
    spawnComponents.push(
      'Renderable3D',
      'transform3D.Transform',
      'transform3D.PreviousTransform',
      'Orbit3D',
    );
    spawnCalls.push(
      `      const initial3D = {`,
      `        position: { x: 2.2, y: 0.6, z: 0 },`,
      `        rotation: { x: 0, y: 0, z: 0, w: 1 },`,
      `        scale: { x: 1, y: 1, z: 1 },`,
      `      };`,
      `      commands.spawn(`,
      `        Game.Command.spawn(`,
      `          [Actor, { label: 'beacon-3d' }],`,
      `          [Renderable3D, { kind: 'beacon-3d' }],`,
      `          [transform3D.Transform, initial3D],`,
      `          [transform3D.PreviousTransform, initial3D],`,
      `          [Orbit3D, { radius: 2.2, speed: 1.1, phase: 0 }],`,
      `        ),`,
      `      );`,
    );
  }

  const systemsBody: string[] = [];
  const updateSteps: string[] = ['CaptureInput', 'AdvanceTime', 'IncrementTick', 'ApplyControls'];

  if (has2D) {
    systemsBody.push(`  const SnapshotPrevTransform2D = Game.System(
    'Game/SnapshotPrevTransform2D',
    {
      queries: {
        actors: Game.Query({
          selection: {
            prev: Game.Query.write(transform2D.PreviousTransform),
            current: Game.Query.read(transform2D.Transform),
          },
        }),
      },
    },
    ({ queries }) => {
      for (const { count, prev, current } of queries.actors.each()) {
        for (let i = 0; i < count; i++) {
          prev[i] = current[i]!;
        }
      }
    },
  );

  const StepOrbit2D = Game.System(
    'Game/StepOrbit2D',
    {
      resources: {
        time: Game.System.readResource(clock.Time),
        offset: Game.System.readResource(Offset),
      },
      queries: {
        orbiters: Game.Query({
          selection: {
            transform: Game.Query.write(transform2D.Transform),
            orbit: Game.Query.read(Orbit2D),
          },
          with: [Actor],
        }),
      },
    },
    ({ resources, queries }) => {
      const elapsed = Clock.elapsed(resources.time.get());
      const offset = resources.offset.get();
      for (const { count, transform, orbit } of queries.orbiters.each()) {
        for (let i = 0; i < count; i++) {
          const cfg = orbit[i]!;
          const angle = cfg.phase + elapsed * cfg.speed;
          transform[i] = {
            x: cfg.centerX + offset.x + Ops.cos(angle) * cfg.radius,
            y: cfg.centerY + offset.y + Ops.sin(angle) * cfg.radius,
            rotation: angle,
            scaleX: 1,
            scaleY: 1,
          };
        }
      }
    },
  );`);
    updateSteps.push('SnapshotPrevTransform2D', 'StepOrbit2D');
  }

  if (has3D) {
    systemsBody.push(`  const SnapshotPrevTransform3D = Game.System(
    'Game/SnapshotPrevTransform3D',
    {
      queries: {
        actors: Game.Query({
          selection: {
            prev: Game.Query.write(transform3D.PreviousTransform),
            current: Game.Query.read(transform3D.Transform),
          },
        }),
      },
    },
    ({ queries }) => {
      for (const { count, prev, current } of queries.actors.each()) {
        for (let i = 0; i < count; i++) {
          prev[i] = current[i]!;
        }
      }
    },
  );

  const StepOrbit3D = Game.System(
    'Game/StepOrbit3D',
    {
      resources: {
        time: Game.System.readResource(clock.Time),
        offset: Game.System.readResource(Offset),
      },
      queries: {
        orbiters: Game.Query({
          selection: {
            transform: Game.Query.write(transform3D.Transform),
            orbit: Game.Query.read(Orbit3D),
          },
          with: [Actor],
        }),
      },
    },
    ({ resources, queries }) => {
      const elapsed = Clock.elapsed(resources.time.get());
      const offset = resources.offset.get();
      for (const { count, transform, orbit } of queries.orbiters.each()) {
        for (let i = 0; i < count; i++) {
          const cfg = orbit[i]!;
          const angle = cfg.phase + elapsed * cfg.speed;
          transform[i] = {
            position: {
              x: offset.x * 0.02 + Ops.cos(angle) * cfg.radius,
              y: 0.6 + Ops.sin(angle * 2) * 0.25,
              z: offset.y * 0.02 + Ops.sin(angle) * cfg.radius,
            },
            rotation: quatFromAxisAngle({ x: 0, y: 1, z: 0 }, angle),
            scale: { x: 1, y: 1, z: 1 },
          };
        }
      }
    },
  );`);
    updateSteps.push('SnapshotPrevTransform3D', 'StepOrbit3D');
  }

  const snapshotQueries: string[] = [];
  const snapshotBody: string[] = [];
  const snapshotFields: string[] = [
    'ticks: resources.ticks.get()',
    'elapsed: Clock.elapsed(resources.time.get())',
    'offset: resources.offset.get()',
  ];

  if (has2D) {
    snapshotQueries.push(`        actors2D: Game.Query({
          selection: {
            actor: Game.Query.read(Actor),
            transform: Game.Query.read(transform2D.Transform),
          },
        }),`);
    snapshotBody.push(`      const actors2D: Array<{ readonly label: string; readonly x: number; readonly y: number }> = [];
      for (const { count, actor, transform } of queries.actors2D.each()) {
        for (let i = 0; i < count; i++) {
          const t = transform[i]!;
          actors2D.push({ label: actor[i]!.label, x: t.x, y: t.y });
        }
      }`);
    snapshotFields.push('actors2D');
  }

  if (has3D) {
    snapshotQueries.push(`        actors3D: Game.Query({
          selection: {
            actor: Game.Query.read(Actor),
            transform: Game.Query.read(transform3D.Transform),
          },
        }),`);
    snapshotBody.push(`      const actors3D: Array<{ readonly label: string; readonly x: number; readonly y: number; readonly z: number }> = [];
      for (const { count, actor, transform } of queries.actors3D.each()) {
        for (let i = 0; i < count; i++) {
          const pos = transform[i]!.position;
          actors3D.push({ label: actor[i]!.label, x: pos.x, y: pos.y, z: pos.z });
        }
      }`);
    snapshotFields.push('actors3D');
  }

  return `import { ${coreImports.sort().join(', ')} } from 'brought/core';
import {
  ${schemaImports.sort().join(',\n  ')},
} from './schema.ts';

export function createGameSystems(Game: BoundGame, clock: GameClock) {
  const CaptureInput = InputCapture.system(Game, {
    name: 'Game/CaptureInput',
    source: ControlsInput,
    resource: Input,
  });

  const AdvanceTime = Clock.system(Game, {
    name: 'Game/AdvanceTime',
    resource: clock.Time,
  });

  const IncrementTick = Game.System(
    'Game/IncrementTick',
    {
      resources: {
        ticks: Game.System.writeResource(TickCount),
      },
    },
    ({ resources }) => {
      resources.ticks.update((value) => value + 1);
    },
  );

  const ApplyControls = Game.System(
    'Game/ApplyControls',
    {
      resources: {
        time: Game.System.readResource(clock.Time),
        input: Game.System.readResource(Input),
        offset: Game.System.writeResource(Offset),
      },
      events: {
        sfx: Game.System.writeEvent(SfxEvent),
      },
    },
    ({ resources, events }) => {
      const snapshot = resources.input.get();
      const move = snapshot.vectors.move;
      const dt = resources.time.get().dt;
      if (move.x !== 0 || move.y !== 0) {
        const current = resources.offset.get();
        const speed = 160;
        resources.offset.set({
          x: current.x + move.x * speed * dt,
          y: current.y + move.y * speed * dt,
        });
      }
      if (snapshot.actions.pulse.pressed) {
        events.sfx.emit({ cue: 'pulse' });
      }
    },
  );

  const SpawnStarter = Game.System(
    'Game/SpawnStarter',
    {
      commands: Command.allow(Command.spawns(${spawnComponents.join(', ')})),
    },
    ({ commands }) => {
${spawnCalls.join('\n')}
    },
  );

${systemsBody.join('\n\n')}

  const InspectViewState = Game.Inspector(
    'Game/InspectViewState',
    {
      resources: {
        time: Game.System.readResource(clock.Time),
        ticks: Game.System.readResource(TickCount),
        offset: Game.System.readResource(Offset),
      },
      queries: {
${snapshotQueries.join('\n')}
      },
    },
    ({ resources, queries }) => {
${snapshotBody.join('\n')}
      return {
        ${snapshotFields.join(',\n        ')},
      };
    },
  );

  const setup = Game.Schedule(SpawnStarter, Game.Schedule.applyDeferred());
  const update = Game.Schedule(${updateSteps.join(', ')});

  return {
    setup,
    update,
    InspectViewState,
  };
}
`;
}

function buildSimIndex(template: BroughtTemplate): string {
  const fingerprint = TEMPLATE_SAVE_FINGERPRINTS[template];
  return `import {
  createNoopAudioService,
  Snapshot,
  type AudioService,
  type Debug,
  type InputCapture,
} from 'brought/core';
import {
  Audio,
  bindGame,
  ControlsInput,
  createGameClock,
  createIdleControlsSnapshot,
  DEFAULT_TARGET_FPS,
  type GameClock,
  type makeControls,
} from './schema.ts';
import { createGameSystems } from './systems.ts';

export * from './schema.ts';
export * from './systems.ts';

export const SAVE_FINGERPRINT = '${fingerprint}' as const;

export function createInitialResources(clock: GameClock) {
  return {
    Time: clock.start(),
    TickCount: 0,
    Offset: { x: 0, y: 0 },
    Input: createIdleControlsSnapshot(),
  };
}

export function createSaveMigrations() {
  return Snapshot.migrations(SAVE_FINGERPRINT);
}

export interface MakeSimulationOptions {
  /** Fixed simulation tick rate in Hz (driven by \`brought.config.json\` \`targetFps\`). */
  readonly targetFps?: number;
  /** Input source service (live browser controls or scripted headless test controls). */
  readonly controls: InputCapture.SourceOf<ReturnType<typeof makeControls>>;
  /** Audio service (real \`createBroughtAudioService()\` in view, \`createNoopAudioService()\` in tests). */
  readonly audio?: AudioService;
  /** Dev/test debug instrumentation handle (omit in production builds). */
  readonly debug?: Debug.Enabled;
}

export function createSimulation(options: MakeSimulationOptions) {
  const clock = createGameClock(options.targetFps ?? DEFAULT_TARGET_FPS);
  const Game = bindGame(clock);
  const { setup, update, InspectViewState } = createGameSystems(Game, clock);

  const made = Game.Runtime.make({
    services: Game.Runtime.services(
      Game.Runtime.service(ControlsInput, options.controls),
      Game.Runtime.service(Audio, options.audio ?? createNoopAudioService()),
    ),
    resources: createInitialResources(clock),
    saves: createSaveMigrations(),
    debug: options.debug,
  });

  if (!made.ok) {
    throw new Error('Failed to create Brought ECS runtime');
  }

  return {
    clock,
    Game,
    runtime: made.value,
    setup,
    update,
    InspectViewState,
  };
}

export type GameSimulation = ReturnType<typeof createSimulation>;
`;
}

function buildOptionalSimPhysics(physics: Exclude<BroughtPhysicsOption, false>): string {
  const has2D = physics === '2d' || physics === 'both';
  const has3D = physics === '3d' || physics === 'both';
  const parts: string[] = [];

  if (has2D) {
    parts.push(`import { initPhysics2D } from 'brought/physics2d';`);
  }
  if (has3D) {
    parts.push(`import { initPhysics3D } from 'brought/physics3d';`);
  }

  const bodies: string[] = [];
  if (has2D) {
    bodies.push(`export async function createStarterPhysicsWorld2D(targetFps: number = 60) {
  const RAPIER = await initPhysics2D();
  const world = new RAPIER.World({ x: 0, y: 9.81 });
  world.timestep = 1 / targetFps;
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, -4));
  world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5), body);
  return { RAPIER, world, body };
}`);
  }
  if (has3D) {
    bodies.push(`export async function createStarterPhysicsWorld3D(targetFps: number = 60) {
  const RAPIER = await initPhysics3D();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = 1 / targetFps;
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 4, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5), body);
  return { RAPIER, world, body };
}`);
  }

  return `${parts.join('\n')}\n\n${bodies.join('\n\n')}\n`;
}

function buildOptionalSimNetcode(): string {
  return `import { Clock, Descriptor, InputCapture, Netcode, Schema, z } from 'brought/core';

export const netInputSchema = z.object({
  dx: z.number().min(-1).max(1),
  dy: z.number().min(-1).max(1),
});

export type NetInput = z.infer<typeof netInputSchema>;

const netSeatsResult = Netcode.seats(netInputSchema, {
  count: 2,
  idle: { dx: 0, dy: 0 },
});
if (!netSeatsResult.ok) {
  throw new Error(\`Invalid netcode seat definition: \${netSeatsResult.error.reason}\`);
}
export const NetSeats = netSeatsResult.value;

export const NetInputService = Descriptor.Service<Netcode.Source<NetInput>>()('Game/NetInput');
export const NetInputs = Descriptor.TransientResource<
  InputCapture.SnapshotOf<typeof NetInputService>
>()('Game/NetInputs');
export const NetPos = Descriptor.ConstructedResource(
  z.object({ x: z.number(), y: z.number() }),
)('Game/NetPos');
export const NET_STEP = Clock.hz(60);
export const NetTime = Clock.resource('Game/NetTime', NET_STEP);

const NetRoot = Schema.defineRoot('GameNet');
export const NetGame = Schema.bind(
  Schema.fragment({
    resources: { NetTime, NetInputs, NetPos },
  }),
  NetRoot,
);

const CaptureNetInputs = InputCapture.system(NetGame, {
  name: 'GameNet/CaptureInputs',
  source: NetInputService,
  resource: NetInputs,
});

const AdvanceNetTime = Clock.system(NetGame, {
  name: 'GameNet/AdvanceTime',
  resource: NetTime,
});

const StepNetMove = NetGame.System(
  'GameNet/StepMove',
  {
    resources: {
      inputs: NetGame.System.readResource(NetInputs),
      pos: NetGame.System.writeResource(NetPos),
    },
  },
  ({ resources }) => {
    const inputs = resources.inputs.get();
    const p0 = inputs[0] ?? { dx: 0, dy: 0 };
    const p1 = inputs[1] ?? { dx: 0, dy: 0 };
    const current = resources.pos.get();
    resources.pos.set({
      x: current.x + p0.dx + p1.dx,
      y: current.y + p0.dy + p1.dy,
    });
  },
);

export const netSimulate = NetGame.Schedule(CaptureNetInputs, AdvanceNetTime, StepNetMove);

export function makeNetRuntime(source: Netcode.Source<NetInput>) {
  return NetGame.Runtime.make({
    services: NetGame.Runtime.services(NetGame.Runtime.service(NetInputService, source)),
    resources: {
      NetTime: Clock.start(NET_STEP),
      NetInputs: [],
      NetPos: { x: 0, y: 0 },
    },
  });
}
`;
}

function buildViewRender(template: BroughtTemplate): string {
  const has2D = template === '2d' || template === 'mixed';
  const has3D = template === '3d' || template === 'mixed';

  const render2DImports: string[] = ['RenderSync', 'type NodeRegistry'];
  if (has2D) {
    render2DImports.push('PIXI');
  }
  const render3DImports: string[] = has3D
    ? ['applyTransform3D', 'blendTransform3D', 'PIXI3D']
    : [];

  const simImports: string[] = ['Audio', 'SfxEvent', 'type BoundGame'];
  if (has2D) {
    simImports.push('Renderable2D', 'transform2D');
  }
  if (has3D) {
    simImports.push('Renderable3D', 'transform3D');
  }

  const serviceDecls: string[] = [
    `export const RenderClock = Descriptor.Service<{ readonly alpha: number }>()('Game/RenderClock');`,
  ];
  if (has2D) {
    serviceDecls.push(
      `export const Nodes2D = Descriptor.Service<NodeRegistry.HierarchicalNodeRegistry<PIXI.Container>>()('Game/Nodes2D');`,
    );
  }
  if (has3D) {
    serviceDecls.push(
      `export const Nodes3D = Descriptor.Service<NodeRegistry.HierarchicalNodeRegistry<PIXI3D.Container3D>>()('Game/Nodes3D');`,
    );
  }

  const scheduleSystems: string[] = [];
  const systemDecls: string[] = [];

  if (has2D) {
    systemDecls.push(`  const Sync2D = RenderSync.system(Game, {
    name: 'Game/Sync2D',
    renderable: Renderable2D,
    registry: Nodes2D,
    create: () => {
      const container = new PIXI.Container();
      const dot = new PIXI.Graphics()
        .circle(0, 0, 18)
        .fill(0x38bdf8)
        .stroke({ width: 3, color: 0xe0f2fe });
      container.addChild(dot);
      return container;
    },
    apply: () => {},
  });

  const Interpolate2D = RenderSync.interpolate(Game, {
    name: 'Game/Interpolate2D',
    registry: Nodes2D,
    previous: transform2D.PreviousTransform,
    current: transform2D.Transform,
    clock: RenderClock,
    blend: (from, to, alpha) => ({
      x: from.x + (to.x - from.x) * alpha,
      y: from.y + (to.y - from.y) * alpha,
      rotation: from.rotation + (to.rotation - from.rotation) * alpha,
      scaleX: from.scaleX + (to.scaleX - from.scaleX) * alpha,
      scaleY: from.scaleY + (to.scaleY - from.scaleY) * alpha,
    }),
    place: (node, transform) => {
      node.position.set(transform.x, transform.y);
      node.rotation = transform.rotation;
      node.scale.set(transform.scaleX, transform.scaleY);
    },
  });`);
    scheduleSystems.push('Sync2D', 'Interpolate2D');
  }

  if (has3D) {
    systemDecls.push(`  const Sync3D = RenderSync.system(Game, {
    name: 'Game/Sync3D',
    renderable: Renderable3D,
    registry: Nodes3D,
    create: () =>
      new PIXI3D.Mesh3D({
        geometry: new PIXI3D.CubeGeometry({ width: 1.1, height: 1.1, depth: 1.1 }),
        material: new PIXI3D.Material3D({
          baseColor: 0x38bdf8,
          metallic: 0.2,
          roughness: 0.35,
        }),
      }),
    apply: () => {},
  });

  const Interpolate3D = RenderSync.interpolate(Game, {
    name: 'Game/Interpolate3D',
    registry: Nodes3D,
    previous: transform3D.PreviousTransform,
    current: transform3D.Transform,
    clock: RenderClock,
    blend: blendTransform3D,
    place: (node, transform) => {
      applyTransform3D(node, transform);
    },
  });`);
    scheduleSystems.push('Sync3D', 'Interpolate3D');
  }

  systemDecls.push(`  const PlayAudioEvents = Game.System(
    'Game/PlayAudioEvents',
    {
      events: {
        sfx: Game.System.readEvent(SfxEvent),
      },
      services: {
        audio: Game.System.service(Audio),
      },
    },
    ({ events, services }) => {
      for (const evt of events.sfx.all()) {
        services.audio.play(evt.cue, { channel: 'sfx' });
      }
    },
  );`);
  scheduleSystems.push('PlayAudioEvents');

  const render3DImportBlock =
    render3DImports.length > 0
      ? `\nimport {\n  ${render3DImports.sort().join(',\n  ')},\n} from 'brought/render3d';`
      : '';

  return `import { Descriptor } from 'brought/core';
import {
  ${render2DImports.sort().join(',\n  ')},
} from 'brought/render';${render3DImportBlock}
import {
  ${simImports.sort().join(',\n  ')},
} from '../sim/schema.ts';

${serviceDecls.join('\n')}

export function createRenderSchedule(Game: BoundGame) {
${systemDecls.join('\n\n')}

  return Game.Schedule(${scheduleSystems.join(', ')});
}
`;
}

function buildOptionalViewAudio(): string {
  return `import { createBroughtAudioService, createProceduralSfx } from 'brought/audio';
import type { AudioService } from 'brought/core';

export interface GameAudioBundle {
  readonly service: AudioService;
  readonly procedural: ReturnType<typeof createProceduralSfx>;
  dispose(): void;
}

/**
 * View-only audio bundle backed by \`@pixi/sound\` with procedural Web Audio fallback
 * for starter SFX cues (\`'pulse'\`).
 */
export function createGameAudio(): GameAudioBundle {
  const base = createBroughtAudioService();
  const procedural = createProceduralSfx();

  const service: AudioService = {
    ...base,
    play(alias, options) {
      const handle = base.play(alias, options);
      if (handle === null && alias === 'pulse') {
        procedural.playPreset('coin');
      }
      return handle;
    },
  };

  return {
    service,
    procedural,
    dispose(): void {
      procedural.dispose();
      base.dispose();
    },
  };
}
`;
}

function buildViewIndex(template: BroughtTemplate, title: string): string {
  const has2D = template === '2d' || template === 'mixed';
  const has3D = template === '3d' || template === 'mixed';

  const render2DImports: string[] = ['PIXI'];
  if (!has3D) {
    render2DImports.push('createBroughtRenderer');
  }
  if (has2D) {
    render2DImports.push('PixiNodeRegistry');
  }

  const render3DImports: string[] = has3D
    ? ['createBroughtRenderer3D', 'PIXI3D', 'Pixi3DNodeRegistry']
    : [];

  const registrySetup: string[] = [];
  const exposedFields: string[] = ['renderClock'];
  const clearCalls: string[] = [];

  if (has2D) {
    registrySetup.push(`  const nodes2D = PixiNodeRegistry.make(renderer.world2d);`);
    exposedFields.push('nodes2D');
    clearCalls.push(`      nodes2D.clear();`);
  }
  if (has3D) {
    registrySetup.push(
      `  if (!renderer.world3d) {\n    throw new Error('Expected 3D world container when enable3D is true');\n  }\n  const nodes3D = Pixi3DNodeRegistry.make(renderer.world3d);`,
    );
    exposedFields.push('nodes3D');
    clearCalls.push(`      nodes3D.clear();`);
  }

  const render3DImportBlock =
    render3DImports.length > 0
      ? `\nimport {\n  ${render3DImports.sort().join(',\n  ')},\n} from 'brought/render3d';`
      : '';

  const rendererInitBlock = has3D
    ? `  const renderer = await createBroughtRenderer3D({
    ...config.renderer,
    mount: container,
    resizeTo: container,
    enable3D: true,
  });

  if (renderer.view3d && renderer.world3d) {
    renderer.view3d.camera.position.set(0, 3.2, 6.5);
    renderer.view3d.camera.lookAt({ x: 0, y: 0.5, z: 0 });

    const sun = new PIXI3D.DirectionalLight({ color: 0xffffff, intensity: 3.0 });
    sun.position.set(4, 6, 4);
    sun.lookAt({ x: 0, y: 0, z: 0 });
    renderer.world3d.addChild(sun);

    const ambient = new PIXI3D.AmbientLight({ color: 0x6b8cff, intensity: 0.7 });
    renderer.world3d.addChild(ambient);
  }`
    : `  const renderer = await createBroughtRenderer({
    ...config.renderer,
    mount: container,
    resizeTo: container,
  });`;

  return `import type { BroughtGameConfig } from 'brought/core';
import {
  ${render2DImports.sort().join(',\n  ')},
} from 'brought/render';${render3DImportBlock}

export { createRenderSchedule, RenderClock${has2D ? ', Nodes2D' : ''}${has3D ? ', Nodes3D' : ''} } from './render.ts';

export async function createGameView(
  container: HTMLElement,
  config: BroughtGameConfig,
) {
${rendererInitBlock}

  const renderClock = { alpha: 0 };
${registrySetup.join('\n')}

  const hudLabel = new PIXI.BitmapText({
    text: ${JSON.stringify(title)},
    style: {
      fontFamily: 'monospace',
      fontSize: 16,
      fill: 0xe2e8f0,
    },
  });
  hudLabel.position.set(16, 14);
  renderer.hudLayer.addChild(hudLabel);

  return {
    backend: renderer.backend,
    ${exposedFields.join(',\n    ')},
    prepareFrame(alpha: number): void {
      renderClock.alpha = alpha;
      ${
        has2D
          ? `renderer.world2d.position.set(
        renderer.app.screen.width * 0.5,
        renderer.app.screen.height * 0.5,
      );`
          : ''
      }
    },
    present(ticks: number): void {
      hudLabel.text = \`${title} | \${renderer.backend.toUpperCase()} | tick \${ticks}\`;
      renderer.renderFrame();
    },
    dispose(): void {
${clearCalls.join('\n')}
      renderer.dispose();
    },
  };
}
`;
}

function buildLintEntry(): string {
  return `import {
  createNoopAudioService,
  Debug,
  defineGameConfig,
  Gamepad,
  HostClock,
  Keyboard,
  type BroughtGameConfig,
} from 'brought/core';
import { createSimulation, keyBindings, makeControls, padBindings } from './sim/index.ts';

export const lintTarget = async () => {
  const configMod = (await import('../brought.config.json', {
    with: { type: 'json' },
  })) as { readonly default: BroughtGameConfig };
  const config = defineGameConfig(configMod.default);

  const sim = createSimulation({
    targetFps: config.targetFps,
    controls: makeControls({
      keyboard: Keyboard.scripted(keyBindings, []),
      gamepad: Gamepad.scripted(padBindings, []),
    }),
    audio: createNoopAudioService(),
    debug: Debug.enable({ hostClock: HostClock.test() }),
  });

  const { createRenderSchedule } = await import('./view/render.ts');
  const render = createRenderSchedule(sim.Game);

  return {
    runtime: sim.runtime,
    schedules: { setup: sim.setup, update: sim.update },
    describe: { render },
  };
};
`;
}

function buildMainEntry(
  template: BroughtTemplate,
  features: CreateGameResult['features'],
): string {
  const has2D = template === '2d' || template === 'mixed';
  const has3D = template === '3d' || template === 'mixed';

  const coreValueImports = [
    'BrowserHostClock',
    'BrowserTickSource',
    'Debug',
    'defineGameConfig',
    'FixedLoop',
    'Gamepad',
    'Inspector',
    'Keyboard',
    'Result',
    ...(features.logging ? ['Snapshot'] : []),
  ];

  const audioImport = features.audio
    ? `import { createGameAudio } from './view/audio.ts';`
    : `import { createBroughtAudioService } from 'brought/audio';`;

  const optionalImports: string[] = [];
  if (features.logging) {
    optionalImports.push(`import {
  createBroughtLogger,
  createConsoleSink,
  createDesktopIpcSink,
  exportDiagnosticBundle,
  formatDiagnosticSummaryText,
  installGlobalErrorCapture,
  saveDiagnosticBundleToDesktop,
} from 'brought/logging';`);
  }
  if (features.save) {
    optionalImports.push(
      `import { createAutoSaveStore, createUnifiedSaveSystem } from 'brought/save';`,
    );
  }
  if (features.steam) {
    const steamSymbols = ['createSteamService'];
    if (features.save) {
      steamSymbols.push('createSteamCloudSaveStore', 'scopeStorageNamespaceForSteam');
    }
    optionalImports.push(
      `import { ${steamSymbols.sort().join(', ')} } from 'brought/steam';`,
    );
  }

  const audioInit = features.audio
    ? `  const audioBundle = createGameAudio();\n  const audio = audioBundle.service;`
    : `  const audio = createBroughtAudioService();`;

  const audioDispose = features.audio ? `    audioBundle.dispose();` : `    audio.dispose();`;

  const viewImports = ['createGameView', 'createRenderSchedule', 'RenderClock'];
  const viewServices = [`Game.Runtime.service(RenderClock, view.renderClock)`];
  if (has2D) {
    viewImports.push('Nodes2D');
    viewServices.push(`Game.Runtime.service(Nodes2D, view.nodes2D)`);
  }
  if (has3D) {
    viewImports.push('Nodes3D');
    viewServices.push(`Game.Runtime.service(Nodes3D, view.nodes3D)`);
  }

  const optionalSetupBlocks: string[] = [];
  if (features.logging) {
    optionalSetupBlocks.push(`  const logger = createBroughtLogger({
    level: import.meta.env.DEV ? 'debug' : (config.logging?.level ?? 'info'),
    category: config.id,
    maxEntries: config.logging?.maxEntries ?? 2000,
    redact: config.logging?.redact ?? true,
    sinks: [
      createConsoleSink({ minLevel: import.meta.env.DEV ? 'debug' : 'warn' }),
      createDesktopIpcSink(),
    ],
  });
  const uninstallGlobalErrors = installGlobalErrorCapture(logger);`);
  }

  if (features.steam) {
    optionalSetupBlocks.push(`  const steam = createSteamService();
  const steamUser = await steam.getUserInfo();
  if (steamUser) {
    void steam.setRichPresence('status', 'Playing');
  }`);
  }

  if (features.save) {
    if (features.steam) {
      optionalSetupBlocks.push(`  const localSaveStore = createAutoSaveStore({
    namespace: scopeStorageNamespaceForSteam(
      config.save?.namespace ?? config.id,
      steamUser?.steamId,
    ),
  });
  const saveStore = createSteamCloudSaveStore({ fallback: localSaveStore });
  const saveSystem = createUnifiedSaveSystem({
    store: saveStore,${features.logging ? "\n    logger: logger.child('save')," : ''}
    defaultCompression: config.save?.defaultCompression ?? 'gzip',
    createBackupByDefault: config.save?.backupOnWrite ?? true,
  });`);
    } else {
      optionalSetupBlocks.push(`  const saveStore = createAutoSaveStore({
    namespace: config.save?.namespace ?? config.id,
  });
  const saveSystem = createUnifiedSaveSystem({
    store: saveStore,${features.logging ? "\n    logger: logger.child('save')," : ''}
    defaultCompression: config.save?.defaultCompression ?? 'gzip',
    createBackupByDefault: config.save?.backupOnWrite ?? true,
  });`);
    }
  }

  const onRuntimeFail = (msg: string): string =>
    features.logging
      ? `    logger.fatal(${JSON.stringify(msg)});\n    throw new Error(${JSON.stringify(msg)});`
      : `    throw new Error(${JSON.stringify(msg)});`;

  const bootDiagnosticsBlock = features.logging
    ? `
  logger.info('Game booted', {
    backend: view.backend,
    targetFps: config.targetFps,${features.save ? '\n    saveBackend: saveStore.backend,' : ''}${features.steam ? '\n    steamAvailable: steamUser !== null,\n    isSteamDeck: steamUser?.isSteamDeck ?? false,' : ''}
  });

  const exportPlayerFeedbackBundle = async (userNote?: string) => {
    const state = Inspector.run(runtime, InspectViewState);
    const checksum = Snapshot.checksum(runtime);
    const bundle = await exportDiagnosticBundle({
      game: {
        id: config.id,
        name: config.name,
        version: config.version,
        targetFps: config.targetFps,
      },
      logger,
      renderer: { backend: view.backend },
      simulation: {
        tickStep: state.ticks,
        hz: config.targetFps,
        worldChecksum: checksum.ok ? checksum.value : undefined,
      },${features.steam ? '\n      steam: {\n        available: steamUser !== null,\n        appId: steamUser?.appId ?? config.steam?.appId,\n        isSteamDeck: steamUser?.isSteamDeck ?? false,\n        cloudEnabled: await steam.cloudIsEnabled(),\n      },' : ''}${features.save ? '\n      saves: await saveSystem.getDiagnosticSummary(),' : ''}
      userNote,
    });
    const summaryText = formatDiagnosticSummaryText(bundle);
    const desktopResult = await saveDiagnosticBundleToDesktop(bundle, undefined, {
      reveal: false,
    });
    return { bundle, summaryText, desktopResult };
  };

  (
    globalThis as {
      __broughtExportDiagnostics?: typeof exportPlayerFeedbackBundle;
    }
  ).__broughtExportDiagnostics = exportPlayerFeedbackBundle;`
    : '';

  const logErrorExpr = (msg: string, expr: string): string =>
    features.logging
      ? `logger.error(${JSON.stringify(msg)}, { error: String(${expr}) });`
      : `console.error(${JSON.stringify(msg)}, ${expr});`;

  const flushOnHide = features.logging ? '\n    void logger.flush();' : '';
  const cleanupTail: string[] = [];
  if (features.save) {
    cleanupTail.push('    void saveSystem.dispose();');
  }
  if (features.logging) {
    cleanupTail.push('    uninstallGlobalErrors();', '    void logger.dispose();');
  }

  return `import { ${coreValueImports.sort().join(', ')}, type BroughtGameConfig } from 'brought/core';
${audioImport}${optionalImports.length > 0 ? `\n${optionalImports.join('\n')}` : ''}
import gameConfigJson from '../brought.config.json';
import {
  Audio, bindGame, ControlsInput, createGameClock, createGameSystems,
  createInitialResources, createSaveMigrations, keyBindings, makeControls, padBindings,
} from './sim/index.ts';
import { ${viewImports.sort().join(', ')} } from './view/index.ts';

let activeCleanup: (() => void) | null = null;

async function bootstrap(): Promise<void> {
  const container = document.getElementById('app');
  if (!container) throw new Error('Missing #app root element');

  const config = defineGameConfig(gameConfigJson as unknown as BroughtGameConfig);
${optionalSetupBlocks.length > 0 ? `\n${optionalSetupBlocks.join('\n\n')}\n` : ''}
  const clock = createGameClock(config.targetFps);
  const Game = bindGame(clock);
  const { setup, update, InspectViewState } = createGameSystems(Game, clock);
  const renderSchedule = createRenderSchedule(Game);

  const view = await createGameView(container, config);
${audioInit}
  const controls = makeControls({
    keyboard: Keyboard.actions(window, keyBindings),
    gamepad: Gamepad.actions(window, padBindings),
  });

  const made = Game.Runtime.make({
    services: Game.Runtime.services(
      Game.Runtime.service(ControlsInput, controls),
      Game.Runtime.service(Audio, audio),
      ${viewServices.join(',\n      ')},
    ),
    resources: createInitialResources(clock),
    saves: createSaveMigrations(),
    debug: import.meta.env.DEV ? Debug.enable({ hostClock: BrowserHostClock.make(window) }) : undefined,
  });
  if (!made.ok) {
${onRuntimeFail('Failed to create Brought ECS runtime')}
  }
  const runtime = made.value;

  const initialized = runtime.tick(setup);
  if (!initialized.ok) {
${onRuntimeFail('Failed to run setup schedule')}
  }
${bootDiagnosticsBlock}
  const renderFrame = (alpha: number): void => {
    view.prepareFrame(alpha);
    const rendered = runtime.tick(renderSchedule);
    if (!rendered.ok) ${logErrorExpr('Render schedule failed', 'rendered.error')}
    view.present(Inspector.run(runtime, InspectViewState).ticks);
  };
  renderFrame(0);

  let paused = document.visibilityState === 'hidden';
  const started = FixedLoop.start({
    source: BrowserTickSource.make(window),
    step: clock.step,
    maxFrameSeconds: 0.25,
    maxStepsPerFrame: 5,
    update: () => (paused ? Result.success(undefined) : runtime.tick(update)),
    render: (frame) => renderFrame(frame.alpha),
    onFailure: (failure) => {
      ${logErrorExpr('Simulation tick failed', 'failure')}
    },
  });
  if (!started.ok) {
${onRuntimeFail('Failed to start Brought fixed-step loop')}
  }
  const loop = started.value;

  // Pause & reset accumulator cleanly on Steam Alt-Tab/Overlay, Electron hide, or Web tab switch.
  const pauseLoop = (): void => {
    paused = true;
    audio.pauseAll();
    loop.reset();${flushOnHide}
  };
  const onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      pauseLoop();
    } else {
      paused = false;
      audio.resumeAll();
      loop.reset();
    }
  };

  let disposed = false;
  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', pauseLoop);
    window.removeEventListener('beforeunload', cleanup);
    loop.stop();
    controls.dispose();
${audioDispose}
    view.dispose();${cleanupTail.length > 0 ? `\n${cleanupTail.join('\n')}` : ''}
  };

  activeCleanup = cleanup;
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', pauseLoop);
  window.addEventListener('beforeunload', cleanup);
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    activeCleanup?.();
    activeCleanup = null;
  });
}

void bootstrap();
`;
}

function buildSimTest(
  template: BroughtTemplate,
  features: CreateGameResult['features'],
): string {
  const has2D = template === '2d' || template === 'mixed';
  const has3D = template === '3d' || template === 'mixed';

  const testingImports = [
    'assertDeterministicRun',
    'assertSnapshotRoundTrip',
    'stepFixedTicks',
    'verifyDeterminism',
  ];
  if (features.netcode) {
    testingImports.push('assertRollbackDeterminism');
  }

  const extraImports: string[] = [];
  const extraTests: string[] = [];

  if (features.physics === '2d' || features.physics === 'both') {
    extraImports.push(
      `import { createStarterPhysicsWorld2D${features.physics === 'both' ? ', createStarterPhysicsWorld3D' : ''} } from '../src/sim/physics.ts';`,
    );
    extraTests.push(`
  it('steps headless Rapier 2D-compat physics deterministically', async () => {
    const { world, body } = await createStarterPhysicsWorld2D(60);
    const startY = body.translation().y;
    for (let i = 0; i < 30; i++) {
      world.step();
    }
    expect(body.translation().y).toBeGreaterThan(startY);
    world.free();
  });`);
  } else if (features.physics === '3d') {
    extraImports.push(`import { createStarterPhysicsWorld3D } from '../src/sim/physics.ts';`);
  }

  if (features.physics === '3d' || features.physics === 'both') {
    extraTests.push(`
  it('steps headless Rapier 3D-compat physics deterministically', async () => {
    const { world, body } = await createStarterPhysicsWorld3D(60);
    const startY = body.translation().y;
    for (let i = 0; i < 30; i++) {
      world.step();
    }
    expect(body.translation().y).toBeLessThan(startY);
    world.free();
  });`);
  }

  if (features.netcode) {
    extraImports.push(
      `import { makeNetRuntime, NetSeats, netSimulate } from '../src/sim/netcode.ts';`,
    );
    extraTests.push(`
  it('verifies rollback netcode determinism via assertRollbackDeterminism', () => {
    const report = assertRollbackDeterminism({
      makeRuntime: makeNetRuntime,
      seats: NetSeats,
      simulate: netSimulate,
      rewind: 4,
      ticks: 30,
      inputForTick: (tick) => ({ dx: tick % 2 === 0 ? 1 : 0, dy: 0 }),
    });
    expect(report.ticksExecuted).toBe(30);
    expect(report.status.rollbacks).toBeGreaterThan(0);
  });`);
  }

  return `import {
  createNoopAudioService,
  Debug,
  Gamepad,
  HostClock,
  Inspector,
  Keyboard,
} from 'brought/core';
import {
  ${testingImports.sort().join(',\n  ')},
} from 'brought/testing';
import { describe, expect, it } from 'vitest';
import { createSimulation, keyBindings, makeControls, padBindings } from '../src/sim/index.ts';
${extraImports.join('\n')}

function makeHeadlessSim(
  keyTimeline: Parameters<typeof Keyboard.scripted<typeof keyBindings>>[1] = [],
  padTimeline: Parameters<typeof Gamepad.scripted<typeof padBindings>>[1] = [],
  targetFps: number = 60,
) {
  const sim = createSimulation({
    targetFps,
    controls: makeControls({
      keyboard: Keyboard.scripted(keyBindings, keyTimeline),
      gamepad: Gamepad.scripted(padBindings, padTimeline),
    }),
    audio: createNoopAudioService(),
    debug: Debug.enable({ hostClock: HostClock.test() }),
  });
  const init = sim.runtime.tick(sim.setup);
  expect(init.ok).toBe(true);
  return sim;
}

describe('simulation determinism and snapshot round-trip', () => {
  it('produces identical checksums across independent headless runs with scripted keyboard and gamepad controls', () => {
    const timeline = [
      { frame: 5, press: ['move.right', 'pulse'] as const },
      { frame: 20, release: ['move.right', 'pulse'] as const },
    ];
    const sharedUpdate = makeHeadlessSim().update;

    const report = assertDeterministicRun({
      createRuntime: () => makeHeadlessSim(timeline).runtime,
      ticks: 120,
      step: (runtime) => runtime.tick(sharedUpdate),
    });
    expect(report.deterministic).toBe(true);
    expect(report.ticksExecuted).toBe(120);

    const sim = makeHeadlessSim(timeline);
    const stepped = stepFixedTicks(sim.runtime, sim.update, 120);
    expect(stepped).toEqual({ ok: true, ticksExecuted: 120 });

    const view = Inspector.run(sim.runtime, sim.InspectViewState);
    expect(view.ticks).toBe(120);
    expect(view.elapsed).toBe(2);
    expect(view.offset.x).toBeGreaterThan(0);
    ${has2D ? 'expect(view.actors2D.length).toBe(1);' : ''}
    ${has3D ? 'expect(view.actors3D.length).toBe(1);' : ''}

    // Verify Gamepad left stick + south button drives the same simulation deterministically.
    const padSim = makeHeadlessSim([], [
      { frame: 5, left: { x: 1, y: 0 }, press: ['south'] },
      { frame: 20, left: { x: 0, y: 0 }, release: ['south'] },
    ]);
    expect(stepFixedTicks(padSim.runtime, padSim.update, 40).ok).toBe(true);
    expect(Inspector.run(padSim.runtime, padSim.InspectViewState).offset.x).toBeGreaterThan(0);
  });

  it('saves and restores cleanly through JSON and verifies determinism report shape', () => {
    const sim = makeHeadlessSim();
    const stepped = stepFixedTicks(sim.runtime, sim.update, 60);
    expect(stepped.ok).toBe(true);

    const roundTrip = assertSnapshotRoundTrip(sim.runtime);
    expect(roundTrip.checksumAfter).toBe(roundTrip.checksumBefore);

    const check = verifyDeterminism({
      createRuntime: () => makeHeadlessSim().runtime,
      ticks: 30,
      step: (runtime) => runtime.tick(sim.update),
    });
    expect(check.deterministic).toBe(true);
  });${extraTests.join('\n')}
});
`;
}

function buildVitestBrowserConfig(): string {
  return `import { playwright } from '@vitest/browser-playwright';
import { createBroughtBrowserTestOptions } from 'brought/testing';
import { defineConfig } from 'vitest/config';

const browserOpts = createBroughtBrowserTestOptions({
  ci: Boolean(process.env.CI),
  providerFactory: playwright,
});

export default defineConfig({
  test: {
    include: ['tests/**/*.browser.test.ts'],
    isolate: browserOpts.isolate,
    browser: {
      ...browserOpts.browser,
      instances: [...browserOpts.browser.instances],
    },
  },
});
`;
}

function buildBrowserWebGpuTest(template: BroughtTemplate): string {
  const has3D = template === '3d' || template === 'mixed';
  if (has3D) {
    return `import { createBroughtRenderer3D } from 'brought/render3d';
import { describe, expect, it } from 'vitest';

describe('WebGPU-first 3D browser renderer smoke test', () => {
  it('initializes a hardware-accelerated 3D renderer backend and mounts a canvas', async () => {
    const container = document.createElement('div');
    container.style.width = '800px';
    container.style.height = '600px';
    document.body.appendChild(container);

    const renderer = await createBroughtRenderer3D({
      mount: container,
      resizeTo: container,
      enable3D: true,
    });

    try {
      expect(['webgpu', 'webgl']).toContain(renderer.backend);
      expect(renderer.app.renderer.name).toBe(renderer.backend);
      expect(container.querySelectorAll('canvas').length).toBeGreaterThan(0);
      renderer.renderFrame();
    } finally {
      renderer.dispose();
      container.remove();
    }
  });
});
`;
  }

  return `import { createBroughtRenderer } from 'brought/render';
import { describe, expect, it } from 'vitest';

describe('WebGPU-first 2D browser renderer smoke test', () => {
  it('initializes a hardware-accelerated 2D renderer backend and mounts a canvas', async () => {
    const container = document.createElement('div');
    container.style.width = '800px';
    container.style.height = '600px';
    document.body.appendChild(container);

    const renderer = await createBroughtRenderer({
      mount: container,
      resizeTo: container,
    });

    try {
      expect(['webgpu', 'webgl']).toContain(renderer.backend);
      expect(renderer.app.renderer.name).toBe(renderer.backend);
      expect(container.querySelectorAll('canvas').length).toBeGreaterThan(0);
      renderer.renderFrame();
    } finally {
      renderer.dispose();
      container.remove();
    }
  });
});
`;
}

function buildIndexHtml(title: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title}</title>
    <style>
      html,
      body,
      #app {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: #0b1020;
      }
    </style>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`;
}

function buildReadme(
  title: string,
  template: BroughtTemplate,
  features: CreateGameResult['features'],
): string {
  const defaultTarballUrl = getBroughtReleaseTarballUrl(BROUGHT_PACKAGE_VERSION);
  const has3D = template === '3d' || template === 'mixed';
  const stackLabel = has3D
    ? `\`@typeonce/ritmo\` + \`pixi.js\` v8 + opt-in \`@pixi/3d\` (\`brought/render3d\`) + Vite 8${features.webOnly ? '' : ' + Electron 45'}`
    : `\`@typeonce/ritmo\` + \`pixi.js\` v8 (\`brought/render\`, zero \`@pixi/3d\`) + Vite 8${features.webOnly ? '' : ' + Electron 45'}`;

  const optInLines: string[] = [];
  if (features.steam) {
    optInLines.push(
      '- **Steam Integration (`brought/steam`)**: Configured in `brought.config.json` (`steam.enabled: true`) with optional `steamworks.js` peer dependency, Steam Deck / Overlay-safe Electron setup, and `pnpm run build:steam` for unpacked SteamPipe depots (gracefully falls back to no-ops on Web/non-Steam launches).',
    );
  }
  if (features.logging) {
    optInLines.push(
      '- **Structured Logging & Diagnostics (`brought/logging`, opt-in)**: Wired in `src/main.ts` with `createBroughtLogger`, `installGlobalErrorCapture`, desktop rotating logs, and privacy-redacted `exportDiagnosticBundle`.',
    );
  }
  if (features.save) {
    optInLines.push(
      `- **Crash-Safe Saving (\`brought/save\`, opt-in)**: Wired in \`src/main.ts\` with ${features.steam ? '`createSteamCloudSaveStore` + `scopeStorageNamespaceForSteam` + ' : ''}\`createAutoSaveStore\` + \`createUnifiedSaveSystem\` (CRC32/gzip/chunked + \`.bak\` recovery).`,
    );
  }

  return `# ${title}

Deterministic ${template === 'mixed' ? '2D + 3D' : template.toUpperCase()} ECS game built with **Brought** (${stackLabel}).

## How to Get / Install Brought

1. **Default (Recommended — Production & Standalone Games)**: Pin the immutable GitHub Release \`.tgz\` tarball URL in \`package.json\` (this is what \`brought create\` configures by default — zero local clone of \`engines/brought\` required, with pnpm global store hardlinking and reproducible CI builds):
   \`\`\`json
   "brought": "${defaultTarballUrl}"
   \`\`\`
   Resolve the latest published release dynamically via \`https://github.com/bratyxd/brought/releases/latest/download/release.json\` or \`gh release view --repo bratyxd/brought --json tagName,assets\` (never hardcode an older release version).
2. **Local Engine Development Override Only**: Pass \`--engine "file:../../../../engines/brought"\` (or add a temporary \`pnpm.overrides\` entry) **only** when actively modifying the Brought engine itself, then switch back to the pinned GitHub Release tarball URL once tagged.

## Architecture

- **\`src/sim/\`**: 100% headless deterministic Ritmo ECS simulation (\`createBroughtClock\` driven by \`brought.config.json\` \`targetFps\`, unified **Keyboard + Gamepad** \`Controls\` / \`InputCapture\`, event-driven \`AudioService\`, and optional Rapier \`-compat\` physics — zero PixiJS, DOM, GPU, Steam, logging-sink, or save-I/O imports).
- **\`src/view/\`**: WebGPU-first PixiJS v8 presentation (${has3D ? '2D via `brought/render` + opt-in 3D via `brought/render3d`' : 'pure 2D via `brought/render` with zero `@pixi/3d`'}) using \`RenderSync.system\`, \`RenderSync.interpolate\`, \`FixedLoop\` \`alpha\` interpolation, \`visibilitychange\`/\`pagehide\` pause handling, and Vite HMR teardown.
${optInLines.length > 0 ? `${optInLines.join('\n')}\n` : ''}- **\`tests/\` (Headless Regression Tests)**: Write or update fast Node Vitest tests under \`tests/\` (using \`brought/testing\`: \`verifyDeterminism\`, \`assertSnapshotRoundTrip\`, \`stepFixedTicks\`, and scripted Keyboard + Gamepad inputs) whenever changing mechanics or fixing bugs.

## Quickstart

\`\`\`sh
pnpm install
pnpm run sync-skills
pnpm run check
\`\`\`

## Scripts

- \`pnpm run dev\` — Start Vite 8 web dev server (WebGPU-first, WebGL2 fallback)
${features.webOnly ? '' : '- `pnpm run dev:desktop` — Launch Electron 45 desktop shell (borderless fullscreen by default, `F11` toggles 1280×720 windowed mode)\n'}- \`pnpm run preview\` — Preview \`dist-web/\` locally (supports \`--coop\` and \`--base /subpath/\`)
- \`pnpm run clean\` — Remove build and replay artifacts (\`dist-web/\`, \`release/\`, \`.replays/\`; supports \`--dry-run\`)
- \`pnpm run build\` — Build lean static Web bundle to \`dist-web/\`
- \`pnpm run build:web\` — Build Web bundle + itch.io-ready ZIP in \`release/\`
${features.webOnly ? '' : '- `pnpm run build:steam` — Build lean Vite web bundle + unpacked SteamPipe-ready Electron depot folder (`--dir`) with `steam_appid.txt` hygiene check\n- `pnpm run build:desktop` — Build Web bundle + package desktop installer with `electron-builder`\n- `pnpm run build:desktop:unpack` — Build unpacked desktop directory (`--dir`) for fast local smoke verification\n- `pnpm run test:smoke` — Launch Electron desktop smoke harness (`BROUGHT_SMOKE_MS=3000`)\n'}- \`pnpm run test:browser\` — Run Vitest + Playwright WebGPU/WebGL browser smoke tests
- \`pnpm run sync-skills\` — Link official Ritmo, PixiJS, and Brought skills into \`.agents/skills/\`
- \`pnpm run doctor\` — Validate Node, pnpm >= 12, TypeScript, locked Ritmo versions, skill links, \`.oxlintrc.json\`, and target readiness
- \`pnpm run check\` — Run \`tsc --noEmit\`, \`oxlint --type-aware\`, \`ritmo-devtools lint src/lint.ts\`, and \`vitest run\`
- Additional CLI tools: ${has3D ? '`pnpm exec brought draco [--check]` (self-host/verify Draco 1.5.7 decoders in `public/draco/`) and ' : ''}\`pnpm exec brought scan | verify | keyboard | layout\` (\`@typeonce/ritmo-devtools\` audits)

## AI Agents

Read [\`AGENTS.md\`](./AGENTS.md) before modifying any code.
`;
}

function buildAgentsMd(
  title: string,
  template: BroughtTemplate,
  features: CreateGameResult['features'],
): string {
  const defaultTarballUrl = getBroughtReleaseTarballUrl(BROUGHT_PACKAGE_VERSION);
  const has3D = template === '3d' || template === 'mixed';
  return `# ${title} — AI Agent Guide

> **MANDATORY RULE FOR ALL AI AGENTS**: Before designing or implementing any game feature, mechanic, rendering effect, or audio change, read and follow the official linked agent skills in \`.agents/skills/\` (auto-linked via \`pnpm run sync-skills\`):
> 1. **Brought Engine**: \`.agents/skills/brought/SKILL.md\` and \`node_modules/brought/AGENTS.md\`
> 2. **Ritmo ECS**: \`node_modules/@typeonce/ritmo/SETUP.md\` and \`.agents/skills/ritmo/SKILL.md\` (plus sibling \`ritmo-*\` skills)
> 3. **PixiJS v8${has3D ? ' / `@pixi/3d`' : ''} / \`@pixi/sound\`**: \`.agents/skills/pixijs/SKILL.md\`${has3D ? ', `.agents/skills/pixijs-3d/SKILL.md`,' : ''} and \`.agents/skills/pixijs-sound/SKILL.md\`

## How to Get / Install Brought

1. **Default (Recommended)**: Pin the latest GitHub Release \`.tgz\` tarball URL in \`package.json\`:
   \`\`\`json
   "brought": "${defaultTarballUrl}"
   \`\`\`
   Resolve the latest published release dynamically via \`https://github.com/bratyxd/brought/releases/latest/download/release.json\` or \`gh release view --repo bratyxd/brought --json tagName,assets\` (never hardcode an older release version). \`brought create\` defaults to the resolved immutable release URL automatically — **zero local clone of \`engines/brought\` is required** (pnpm caches and hardlinks it from its global store).
2. **Local Engine Development Override Only**: Pass \`--engine "file:../../../../engines/brought"\` (or a temporary \`pnpm.overrides\` entry) **ONLY** when actively modifying Brought itself, then switch back to the pinned GitHub Release tarball URL once tagged.

## Non-Negotiable Architecture Rules

1. **Strict 2-Layer Split (\`src/sim/\` <- \`src/view/\`)**
   - Put ALL deterministic gameplay state, components, resources, events, and fixed-step systems inside \`src/sim/\`.
   - \`src/sim/\` MUST remain 100% headless (NEVER import \`brought/render\`, \`brought/render3d\`, \`brought/audio\`, \`brought/electron\`, \`brought/steam\`, \`brought/logging\`, \`brought/save\`, \`pixi.js\`, \`@pixi/3d\`, \`@pixi/sound\`, or DOM/storage globals).
   - Use Ritmo \`Clock\` (never \`Date.now\` or float \`dt\` timers), \`Ops\` + unified \`brought/core\` math (\`Vec2\`/\`Vec3\`/\`Quat\`/\`Box2\`/\`Box3\`, never \`Math.sin\`/\`cos\`/\`**\`), \`Random\` (never \`Math.random\`), and Zod 4 schemas.
   - Put ALL PixiJS v8${has3D ? ' / `@pixi/3d`' : ''} / \`@pixi/sound\` / Steam / host code strictly inside \`src/view/\` and \`src/main.ts\`.

2. **Lean 2D Default & Opt-In Subsystems**
   - **2D vs 3D**: Import pure 2D WebGPU/WebGL2 rendering from \`brought/render\` (\`createBroughtRenderer\` — zero \`@pixi/3d\`). Import 3D rendering only via \`brought/render3d\` (\`createBroughtRenderer3D\` + optional peer \`@pixi/3d\`).
   - **Optional Peer Dependencies**: Install \`@pixi/3d\`, \`@dimforge/rapier2d-compat\`, \`@dimforge/rapier3d-compat\`, or \`steamworks.js\` only when this game uses them.
   - **Opt-In Logging & Saving**: Add \`brought/logging\` (\`createBroughtLogger\` + \`exportDiagnosticBundle\`) and \`brought/save\` (\`createAutoSaveStore\` + \`createUnifiedSaveSystem\`, or \`createSteamCloudSaveStore\` for Steam Cloud) when the game needs persistent saves or crash logs — never write game saves directly to raw \`localStorage\`.
   - **Steam & Web Parity**: Support both **Gamepad and Keyboard** controls, pause cleanly on \`visibilitychange\` / \`pagehide\`, and ship unpacked SteamPipe depots via \`brought build --steam\`${features.webOnly ? ' (when desktop is enabled)' : ''} and itch.io bundles via \`brought build --web --zip\`.

3. **Headless Simulation Regression Tests (Write on Every Mechanic, Refactor & Bug Fix)**
   - Always write or update headless Vitest tests under \`tests/\` whenever adding/changing mechanics, refactoring simulation systems, or fixing bugs.
   - Use \`brought/testing\` (\`verifyDeterminism\`, \`assertSnapshotRoundTrip\`, \`stepFixedTicks\`, \`createRecordingAudioService\`, \`createMemorySaveStore\`, \`createNoopLogger\`) with scripted Keyboard + Gamepad inputs to catch regressions immediately in Node without a browser or GPU.

4. **WebGPU Top Priority & Desktop Defaults**
   - WebGPU is top priority everywhere (\`preference: ['webgpu', 'webgl']\`, never \`'canvas'\`).
   - Electron desktop enables WebGPU out of the box with secure \`brought://\` serving, borderless fullscreen by default (\`F11\` toggles 1280×720 windowed mode), and VSync on by default.
   - ${has3D ? 'Mount 3D nodes under `renderer.world3d` (never clear/hide `view3d.root`), mount 2D HUD under `renderer.hudLayer` after `view3d`,' : 'Mount 2D world nodes under `renderer.world2d` and HUD under `renderer.hudLayer`,'} use \`BitmapText\` for per-frame counters, and pass \`autoUpdate: false\` on animated actors.

5. **Verification Gate (Run After Every Change)**
   \`\`\`sh
   pnpm run sync-skills
   pnpm run check
   \`\`\`
   \`pnpm run check\` enforces \`tsc --noEmit\`, flat \`.oxlintrc.json\` (all 22 \`ritmo/*\` rules), \`ritmo-devtools lint src/lint.ts\`, and headless Vitest tests (\`tests/\`).

6. **Git & Worktree Workflow for Game Development**
   - **Initialize Git Immediately**: Run \`git init\` immediately when starting a new standalone game (or work inside the target games repo) before making gameplay changes.
   - **Small Milestone Commits**: Make small, meaningful, milestone commits as you progress after each passing \`pnpm run check\` (e.g. scaffold, core sim mechanics, view/rendering, audio/juice, UI/save/logging, QA fixes) so full history is preserved and regressions can always be bisected or reverted cleanly.
   - **Parallel Feature Worktrees**: When building multiple independent features in parallel (or coordinating multiple agents), isolate each feature in its own **git worktree** (\`git worktree add -b feat/<name> ../<game>-wt-<name> main\`), commit cleanly in each worktree, merge or rebase back into \`main\` resolving any conflicts explicitly, re-run \`pnpm run check\`, and remove the merged temporary worktree (\`git worktree remove ...\`).
`;
}

function writeProjectFile(root: string, relPath: string, content: string, written: string[]): void {
  const fullPath = path.join(root, relPath);
  mkdirSync(path.dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, 'utf8');
  written.push(relPath);
}

/**
 * Scaffolds a complete Brought ECS game project into `options.dir`.
 */
export function createGameProject(options: CreateGameOptions): CreateGameResult {
  const projectDir = path.resolve(options.dir);
  const template: BroughtTemplate = options.template ?? '2d';
  const slug = toSlug(options.name ?? path.basename(projectDir));
  const title = options.name?.trim() || toTitle(slug);
  const steam = options.steam === true;
  const webOnly = options.webOnly === true;

  if (steam && webOnly) {
    throw new Error(
      'Cannot combine --steam and --web-only: Steam builds require the Electron desktop shell.',
    );
  }

  const features: CreateGameResult['features'] = {
    physics: resolvePhysicsOption(options.physics, template),
    audio: options.audio === true,
    netcode: options.netcode === true,
    logging: options.logging === true,
    save: options.save === true,
    steam,
    webOnly,
  };

  if (existsSync(path.join(projectDir, 'package.json')) && !options.force) {
    throw new Error(
      `Target directory "${projectDir}" already contains package.json. Pass --force to overwrite.`,
    );
  }

  mkdirSync(projectDir, { recursive: true });
  const files: string[] = [];

  writeProjectFile(
    projectDir,
    'package.json',
    `${JSON.stringify(buildPackageJson(slug, title, template, options.engine, features), null, 2)}\n`,
    files,
  );
  writeProjectFile(
    projectDir,
    'pnpm-workspace.yaml',
    features.webOnly
      ? `nodeLinker: hoisted\n`
      : `allowBuilds:\n  electron: true\n  electron-winstaller: true\nnodeLinker: hoisted\n`,
    files,
  );
  writeProjectFile(
    projectDir,
    'tsconfig.json',
    `${JSON.stringify(buildTsConfig(), null, 2)}\n`,
    files,
  );
  writeProjectFile(
    projectDir,
    '.oxlintrc.json',
    `${JSON.stringify(buildOxlintConfig(), null, 2)}\n`,
    files,
  );
  writeProjectFile(
    projectDir,
    'brought.config.json',
    `${JSON.stringify(buildBroughtConfig(slug, title, features), null, 2)}\n`,
    files,
  );
  writeProjectFile(
    projectDir,
    'vite.config.ts',
    `import { defineConfig } from 'vite';\nimport { broughtViteConfig } from 'brought/vite';\n\nexport default defineConfig(broughtViteConfig());\n`,
    files,
  );
  writeProjectFile(
    projectDir,
    'vitest.config.ts',
    `import { defineConfig } from 'vitest/config';\n\nexport default defineConfig({\n  test: {\n    environment: 'node',\n    pool: 'forks',\n    include: ['tests/**/*.test.ts'],\n    exclude: ['tests/**/*.browser.test.ts'],\n  },\n});\n`,
    files,
  );
  writeProjectFile(
    projectDir,
    'vitest.browser.config.ts',
    buildVitestBrowserConfig(),
    files,
  );
  if (!features.webOnly) {
    writeProjectFile(
      projectDir,
      'electron-builder.yml',
      buildElectronBuilderYml(slug, title, features.steam),
      files,
    );
  }
  writeProjectFile(projectDir, 'index.html', buildIndexHtml(title), files);
  writeProjectFile(
    projectDir,
    '.gitignore',
    `node_modules\ndist-web\nrelease\n.agents/skills/\n.replays/\nsteam_appid.txt\n*.tsbuildinfo\n`,
    files,
  );
  writeProjectFile(projectDir, 'src/sim/schema.ts', buildSimSchema(template), files);
  writeProjectFile(projectDir, 'src/sim/systems.ts', buildSimSystems(template), files);
  writeProjectFile(projectDir, 'src/sim/index.ts', buildSimIndex(template), files);
  if (features.physics !== false) {
    writeProjectFile(
      projectDir,
      'src/sim/physics.ts',
      buildOptionalSimPhysics(features.physics),
      files,
    );
  }
  if (features.netcode) {
    writeProjectFile(projectDir, 'src/sim/netcode.ts', buildOptionalSimNetcode(), files);
  }
  writeProjectFile(projectDir, 'src/view/render.ts', buildViewRender(template), files);
  if (features.audio) {
    writeProjectFile(projectDir, 'src/view/audio.ts', buildOptionalViewAudio(), files);
  }
  writeProjectFile(projectDir, 'src/view/index.ts', buildViewIndex(template, title), files);
  writeProjectFile(projectDir, 'src/lint.ts', buildLintEntry(), files);
  writeProjectFile(projectDir, 'src/main.ts', buildMainEntry(template, features), files);
  writeProjectFile(projectDir, 'tests/sim.test.ts', buildSimTest(template, features), files);
  writeProjectFile(
    projectDir,
    'tests/webgpu.browser.test.ts',
    buildBrowserWebGpuTest(template),
    files,
  );
  writeProjectFile(projectDir, 'README.md', buildReadme(title, template, features), files);
  writeProjectFile(projectDir, 'AGENTS.md', buildAgentsMd(title, template, features), files);

  return {
    projectDir,
    slug,
    title,
    template,
    features,
    files,
  };
}

export function runCreateCommand(options: CreateGameOptions): number {
  const result = createGameProject(options);

  // Best-effort initial skill sync if node_modules are already present.
  if (existsSync(path.join(result.projectDir, 'node_modules'))) {
    syncSkills({ dir: result.projectDir });
  }

  console.log(`[brought] Created ${result.template} ECS game "${result.title}" in ${result.projectDir}`);
  console.log(`  Files created: ${result.files.length}`);
  console.log('');
  console.log('Next steps:');
  console.log(`  cd ${result.projectDir}`);
  console.log('  pnpm install');
  console.log('  pnpm run sync-skills');
  console.log('  pnpm run check');
  console.log('  pnpm run dev            # Web (WebGPU-first, WebGL2 fallback)');
  if (!result.features.webOnly) {
    console.log('  pnpm run dev:desktop    # Electron 45 (WebGPU + Borderless Fullscreen, F11 toggle)');
    console.log('  pnpm run build:steam    # Unpacked SteamPipe-ready Electron depot');
  }
  console.log('  pnpm run build:web      # Lean static Web bundle + itch.io ZIP');
  return 0;
}
