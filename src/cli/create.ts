import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { syncSkills } from './sync-skills.js';
import { getBroughtPinnedVersions, toSlug, toTitle } from './utils.js';

export type BroughtTemplate = 'mixed' | '2d' | '3d';

export interface CreateGameOptions {
  /** Target directory to scaffold the new game into. */
  readonly dir: string;
  /** Project template: `'mixed'` (2D + 3D), `'2d'`, or `'3d'`. Defaults to `'mixed'`. */
  readonly template?: BroughtTemplate;
  /** Dependency specifier for `brought` (e.g. `file:../../../engines/brought` or `^0.1.0`). */
  readonly engine?: string;
  /** Human-readable game title. Defaults to title-cased directory name. */
  readonly name?: string;
  /** Overwrite existing files if target directory already exists. Defaults to `false`. */
  readonly force?: boolean;
}

export interface CreateGameResult {
  readonly projectDir: string;
  readonly slug: string;
  readonly title: string;
  readonly template: BroughtTemplate;
  readonly files: readonly string[];
}

/**
 * Deterministic Ritmo save-schema fingerprints for each starter template's initial schema.
 * Verified via `ritmo-devtools lint src/lint.ts` so every scaffolded project passes
 * `save-schema-unpinned` on the very first run!
 */
export const TEMPLATE_SAVE_FINGERPRINTS: Readonly<Record<BroughtTemplate, string>> = {
  mixed: '5bdc43c119d938c4',
  '2d': 'ea7bf54e9c8dc61f',
  '3d': '562704613a29b0f7',
};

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
                'brought/audio',
                'brought/electron',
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
  engineSpec: string | undefined,
): Record<string, unknown> {
  const v = getBroughtPinnedVersions();
  return {
    name: slug,
    version: '0.1.0',
    description: `${title} — deterministic ECS game powered by Brought`,
    private: true,
    type: 'module',
    main: 'node_modules/brought/dist/electron/main.js',
    engines: {
      node: '>=22.19.0',
    },
    scripts: {
      dev: 'brought dev',
      'dev:desktop': 'brought dev --desktop',
      build: 'brought build',
      'build:desktop': 'brought build --desktop',
      'build:desktop:unpack': 'brought build --desktop --unpack',
      'sync-skills': 'brought sync-skills',
      doctor: 'brought doctor',
      typecheck: 'tsc --noEmit',
      lint: 'oxlint --type-aware',
      'lint:ritmo': 'ritmo-devtools lint src/lint.ts',
      test: 'vitest run',
      check: 'pnpm run typecheck && pnpm run lint && pnpm run lint:ritmo && pnpm run test',
    },
    dependencies: {
      '@typeonce/ritmo': v.ritmo,
      '@typeonce/ritmo-browser': v.ritmo,
      brought: engineSpec ?? `^${v.brought}`,
      zod: v.zod,
    },
    devDependencies: {
      '@typeonce/oxlint-plugin-ritmo': v.ritmo,
      '@typeonce/ritmo-devtools': v.ritmo,
      '@types/node': v.typesNode,
      '@types/web': v.typesWeb,
      '@vitest/browser-playwright': v.vitestBrowserPlaywright,
      electron: v.electron,
      'electron-builder': v.electronBuilder,
      oxlint: v.oxlint,
      'oxlint-tsgolint': v.oxlintTsgolint,
      playwright: v.playwright,
      typescript: v.typescript,
      vite: v.vite,
      vitest: v.vitest,
    },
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

function buildBroughtConfig(slug: string, title: string): Record<string, unknown> {
  return {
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
    },
    web: {
      base: './',
      outDir: 'dist-web',
    },
  };
}

function buildElectronBuilderYml(slug: string, title: string): string {
  return `appId: com.brought.${slug}
productName: ${JSON.stringify(title)}
directories:
  output: release
asar: true
files:
  - dist-web/**/*
  - brought.config.json
  - package.json
  - "!src/**/*"
  - "!tests/**/*"
  - "!.agents/**/*"
  - "!node_modules/**/*"
  - node_modules/brought/package.json
  - node_modules/brought/dist/electron/**/*
win:
  target:
    - nsis
    - zip
mac:
  target:
    - dmg
    - zip
linux:
  target:
    - AppImage
    - tar.gz
`;
}

function buildSimSchema(template: BroughtTemplate): string {
  const has2D = template === '2d' || template === 'mixed';
  const has3D = template === '3d' || template === 'mixed';

  const componentDecls: string[] = [
    `export const Actor = Descriptor.ConstructedComponent(`,
    `  z.object({ label: z.string() }),`,
    `)('Game/Actor');`,
  ];
  const componentKeys = ['Actor'];

  if (has2D) {
    componentDecls.push(
      '',
      `export const Position2D = Descriptor.ConstructedComponent(`,
      `  z.object({ x: z.number(), y: z.number() }),`,
      `)('Game/Position2D');`,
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
    componentKeys.push('Position2D', 'Orbit2D');
  }

  if (has3D) {
    componentDecls.push(
      '',
      `export const Position3D = Descriptor.ConstructedComponent(`,
      `  z.object({ x: z.number(), y: z.number(), z: z.number() }),`,
      `)('Game/Position3D');`,
      '',
      `export const Orbit3D = Descriptor.ConstructedComponent(`,
      `  z.object({`,
      `    radius: z.number().min(0),`,
      `    speed: z.number(),`,
      `    phase: z.number(),`,
      `  }),`,
      `)('Game/Orbit3D');`,
    );
    componentKeys.push('Position3D', 'Orbit3D');
  }

  return `import { Clock, Descriptor, Schema } from '@typeonce/ritmo';
import { z } from 'zod';

export const STEP = Clock.hz(60);

export const Time = Clock.resource('Game/Time', STEP);
export const TickCount = Descriptor.ConstructedResource(z.int().min(0))('Game/TickCount');

${componentDecls.join('\n')}

const Root = Schema.defineRoot('Game');

const schema = Schema.fragment({
  components: {
    ${componentKeys.join(',\n    ')},
  },
  resources: {
    Time,
    TickCount,
  },
});

type SchemaOf = typeof schema;
export interface GameSchema extends SchemaOf {}

const named: GameSchema = schema;
export const Game = Schema.bind(named, Root);
`;
}

function buildSimSystems(template: BroughtTemplate): string {
  const has2D = template === '2d' || template === 'mixed';
  const has3D = template === '3d' || template === 'mixed';

  const imports: string[] = ['Actor', 'Game', 'TickCount', 'Time'];
  if (has2D) {
    imports.push('Orbit2D', 'Position2D');
  }
  if (has3D) {
    imports.push('Orbit3D', 'Position3D');
  }

  const spawnComponents: string[] = ['Actor'];
  const spawnCalls: string[] = [];

  if (has2D) {
    spawnComponents.push('Position2D', 'Orbit2D');
    spawnCalls.push(
      `    commands.spawn(`,
      `      Game.Command.spawn(`,
      `        [Actor, { label: 'beacon-2d' }],`,
      `        [Position2D, { x: 140, y: 0 }],`,
      `        [Orbit2D, { centerX: 0, centerY: 0, radius: 140, speed: 1.5, phase: 0 }],`,
      `      ),`,
      `    );`,
    );
  }

  if (has3D) {
    spawnComponents.push('Position3D', 'Orbit3D');
    spawnCalls.push(
      `    commands.spawn(`,
      `      Game.Command.spawn(`,
      `        [Actor, { label: 'beacon-3d' }],`,
      `        [Position3D, { x: 2.2, y: 0.6, z: 0 }],`,
      `        [Orbit3D, { radius: 2.2, speed: 1.1, phase: 0 }],`,
      `      ),`,
      `    );`,
    );
  }

  const orbitSystems: string[] = [];
  const updateSteps: string[] = ['AdvanceTime', 'IncrementTick'];

  if (has2D) {
    orbitSystems.push(`export const StepOrbit2D = Game.System(
  'Game/StepOrbit2D',
  {
    resources: {
      time: Game.System.readResource(Time),
    },
    queries: {
      orbiters: Game.Query({
        selection: {
          position: Game.Query.write(Position2D),
          orbit: Game.Query.read(Orbit2D),
        },
        with: [Actor],
      }),
    },
  },
  ({ resources, queries }) => {
    const elapsed = Clock.elapsed(resources.time.get());
    for (const { count, position, orbit } of queries.orbiters.each()) {
      for (let i = 0; i < count; i++) {
        const cfg = orbit[i]!;
        const angle = cfg.phase + elapsed * cfg.speed;
        position[i] = {
          x: cfg.centerX + Ops.cos(angle) * cfg.radius,
          y: cfg.centerY + Ops.sin(angle) * cfg.radius,
        };
      }
    }
  },
);`);
    updateSteps.push('StepOrbit2D');
  }

  if (has3D) {
    orbitSystems.push(`export const StepOrbit3D = Game.System(
  'Game/StepOrbit3D',
  {
    resources: {
      time: Game.System.readResource(Time),
    },
    queries: {
      orbiters: Game.Query({
        selection: {
          position: Game.Query.write(Position3D),
          orbit: Game.Query.read(Orbit3D),
        },
        with: [Actor],
      }),
    },
  },
  ({ resources, queries }) => {
    const elapsed = Clock.elapsed(resources.time.get());
    for (const { count, position, orbit } of queries.orbiters.each()) {
      for (let i = 0; i < count; i++) {
        const cfg = orbit[i]!;
        const angle = cfg.phase + elapsed * cfg.speed;
        position[i] = {
          x: Ops.cos(angle) * cfg.radius,
          y: 0.6 + Ops.sin(angle * 2) * 0.25,
          z: Ops.sin(angle) * cfg.radius,
        };
      }
    }
  },
);`);
    updateSteps.push('StepOrbit3D');
  }

  const snapshotQueries: string[] = [];
  const snapshotBody: string[] = [];
  const snapshotFields: string[] = ['ticks: resources.ticks.get()', 'elapsed: Clock.elapsed(resources.time.get())'];

  if (has2D) {
    snapshotQueries.push(`      actors2D: Game.Query({
        selection: {
          actor: Game.Query.read(Actor),
          position: Game.Query.read(Position2D),
        },
      }),`);
    snapshotBody.push(`    const actors2D: Array<{ readonly label: string; readonly x: number; readonly y: number }> = [];
    for (const { count, actor, position } of queries.actors2D.each()) {
      for (let i = 0; i < count; i++) {
        const pos = position[i]!;
        actors2D.push({ label: actor[i]!.label, x: pos.x, y: pos.y });
      }
    }`);
    snapshotFields.push('actors2D');
  }

  if (has3D) {
    snapshotQueries.push(`      actors3D: Game.Query({
        selection: {
          actor: Game.Query.read(Actor),
          position: Game.Query.read(Position3D),
        },
      }),`);
    snapshotBody.push(`    const actors3D: Array<{ readonly label: string; readonly x: number; readonly y: number; readonly z: number }> = [];
    for (const { count, actor, position } of queries.actors3D.each()) {
      for (let i = 0; i < count; i++) {
        const pos = position[i]!;
        actors3D.push({ label: actor[i]!.label, x: pos.x, y: pos.y, z: pos.z });
      }
    }`);
    snapshotFields.push('actors3D');
  }

  return `import { Clock, Command, Ops } from '@typeonce/ritmo';
import {
  ${imports.sort().join(',\n  ')},
} from './schema.ts';

export const AdvanceTime = Clock.system(Game, {
  name: 'Game/AdvanceTime',
  resource: Time,
});

export const IncrementTick = Game.System(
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

export const SpawnStarter = Game.System(
  'Game/SpawnStarter',
  {
    commands: Command.allow(Command.spawns(${spawnComponents.join(', ')})),
  },
  ({ commands }) => {
${spawnCalls.join('\n')}
  },
);

${orbitSystems.join('\n\n')}

export const InspectViewState = Game.Inspector(
  'Game/InspectViewState',
  {
    resources: {
      time: Game.System.readResource(Time),
      ticks: Game.System.readResource(TickCount),
    },
    queries: {
${snapshotQueries.join('\n')}
    },
  },
  ({ resources, queries }) => {
${snapshotBody.join('\n')}
    return {
      ${snapshotFields.join(',\n      ')},
    };
  },
);

export const setup = Game.Schedule(SpawnStarter, Game.Schedule.applyDeferred());
export const update = Game.Schedule(${updateSteps.join(', ')});
`;
}

function buildSimIndex(template: BroughtTemplate): string {
  const fingerprint = TEMPLATE_SAVE_FINGERPRINTS[template];
  return `import { Clock, type Debug, Snapshot } from '@typeonce/ritmo';
import { Game, STEP } from './schema.ts';

export * from './schema.ts';
export * from './systems.ts';

export const SAVE_FINGERPRINT = '${fingerprint}' as const;

export interface MakeSimulationOptions {
  readonly debug?: Debug.Enabled;
}

export function makeSimulation(options: MakeSimulationOptions = {}) {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    resources: {
      Time: Clock.start(STEP),
      TickCount: 0,
    },
    saves: Snapshot.migrations(SAVE_FINGERPRINT),
    debug: options.debug,
  });
  if (!made.ok) {
    throw new Error('Failed to create Brought ECS runtime');
  }
  return made.value;
}

export type GameRuntime = ReturnType<typeof makeSimulation>;
`;
}

function buildLintEntry(): string {
  return `import { Debug, HostClock } from '@typeonce/ritmo';
import { makeSimulation, setup, update } from './sim/index.ts';

export const lintTarget = () => ({
  runtime: makeSimulation({
    debug: Debug.enable({ hostClock: HostClock.test() }),
  }),
  schedules: { setup, update },
});
`;
}

function buildViewIndex(template: BroughtTemplate, title: string): string {
  const has2D = template === '2d' || template === 'mixed';
  const has3D = template === '3d' || template === 'mixed';

  return `import { Inspector } from '@typeonce/ritmo';
import { createBroughtRenderer, PIXI${has3D ? ', PIXI3D' : ''} } from 'brought/render';
import type { BroughtGameConfig } from 'brought';
import { InspectViewState, type GameRuntime } from '../sim/index.ts';

export interface GameViewHandle {
  readonly backend: 'webgpu' | 'webgl';
  sync(runtime: GameRuntime): void;
  dispose(): void;
}

export async function createGameView(
  container: HTMLElement,
  config: BroughtGameConfig,
): Promise<GameViewHandle> {
  const renderer = await createBroughtRenderer({
    ...config.renderer,
    mount: container,
    resizeTo: container,
    enable3D: ${has3D ? 'true' : 'false'},
  });

  ${
    has3D
      ? `if (renderer.view3d && renderer.world3d) {
    renderer.view3d.camera.position.set(0, 3.2, 6.5);
    renderer.view3d.camera.lookAt({ x: 0, y: 0.5, z: 0 });

    const sun = new PIXI3D.DirectionalLight({ color: 0xffffff, intensity: 3.0 });
    sun.position.set(4, 6, 4);
    sun.lookAt({ x: 0, y: 0, z: 0 });
    renderer.world3d.addChild(sun);

    const ambient = new PIXI3D.AmbientLight({ color: 0x6b8cff, intensity: 0.7 });
    renderer.world3d.addChild(ambient);
  }

  const beacon3D = new PIXI3D.Mesh3D({
    geometry: new PIXI3D.CubeGeometry({ width: 1.1, height: 1.1, depth: 1.1 }),
    material: new PIXI3D.Material3D({ baseColor: 0x38bdf8, metallic: 0.2, roughness: 0.35 }),
  });
  renderer.world3d?.addChild(beacon3D);`
      : ''
  }

  ${
    has2D
      ? `const beacon2D = new PIXI.Graphics()
    .circle(0, 0, 18)
    .fill(0x38bdf8)
    .stroke({ width: 3, color: 0xe0f2fe });
  renderer.world2d.addChild(beacon2D);`
      : ''
  }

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
    sync(runtime: GameRuntime): void {
      const state = Inspector.run(runtime, InspectViewState);
      ${
        has2D
          ? `const first2D = state.actors2D[0];
      if (first2D) {
        beacon2D.position.set(
          renderer.app.screen.width * 0.5 + first2D.x,
          renderer.app.screen.height * 0.5 + first2D.y,
        );
      }`
          : ''
      }
      ${
        has3D
          ? `const first3D = state.actors3D[0];
      if (first3D) {
        beacon3D.position.set(first3D.x, first3D.y, first3D.z);
      }`
          : ''
      }
      hudLabel.text = \`${title} | \${renderer.backend.toUpperCase()} | tick \${state.ticks}\`;
      renderer.renderFrame();
    },
    dispose(): void {
      renderer.dispose();
    },
  };
}
`;
}

function buildMainEntry(): string {
  return `import { Debug, FixedLoop } from '@typeonce/ritmo';
import { BrowserHostClock, BrowserTickSource } from '@typeonce/ritmo-browser';
import { defineGameConfig, type BroughtGameConfig } from 'brought';
import gameConfigJson from '../brought.config.json';
import { makeSimulation, setup, STEP, update } from './sim/index.ts';
import { createGameView } from './view/index.ts';

async function bootstrap(): Promise<void> {
  const container = document.getElementById('app');
  if (!container) {
    throw new Error('Missing #app root element');
  }

  const config = defineGameConfig(gameConfigJson as unknown as BroughtGameConfig);
  const runtime = makeSimulation({
    debug: import.meta.env.DEV
      ? Debug.enable({ hostClock: BrowserHostClock.make(window) })
      : undefined,
  });

  const initialized = runtime.tick(setup);
  if (!initialized.ok) {
    throw new Error('Failed to run setup schedule');
  }

  const view = await createGameView(container, config);
  view.sync(runtime);

  const started = FixedLoop.start({
    source: BrowserTickSource.make(window),
    step: STEP,
    maxFrameSeconds: 0.25,
    maxStepsPerFrame: 5,
    update: () => runtime.tick(update),
    render: () => {
      view.sync(runtime);
    },
    onFailure: (failure) => {
      console.error('Simulation tick failed:', failure);
    },
  });
  if (!started.ok) {
    throw new Error('Failed to start Brought fixed-step loop');
  }
  const loop = started.value;

  window.addEventListener('beforeunload', () => {
    loop.stop();
    view.dispose();
  });
}

void bootstrap();
`;
}

function buildSimTest(template: BroughtTemplate): string {
  const has2D = template === '2d' || template === 'mixed';
  const has3D = template === '3d' || template === 'mixed';

  return `import { Debug, HostClock, Inspector, Snapshot } from '@typeonce/ritmo';
import { describe, expect, it } from 'vitest';
import { InspectViewState, makeSimulation, setup, update } from '../src/sim/index.ts';

function runHeadless(ticks: number) {
  const runtime = makeSimulation({
    debug: Debug.enable({ hostClock: HostClock.test() }),
  });
  const init = runtime.tick(setup);
  expect(init.ok).toBe(true);

  for (let i = 0; i < ticks; i++) {
    const stepped = runtime.tick(update);
    expect(stepped.ok).toBe(true);
  }
  return runtime;
}

describe('simulation determinism and snapshot round-trip', () => {
  it('produces identical checksums across independent headless runs', () => {
    const runA = runHeadless(120);
    const runB = runHeadless(120);

    const hashA = Snapshot.checksum(runA);
    const hashB = Snapshot.checksum(runB);
    expect(hashA.ok).toBe(true);
    expect(hashB.ok).toBe(true);
    if (hashA.ok && hashB.ok) {
      expect(hashA.value).toBe(hashB.value);
    }

    const view = Inspector.run(runA, InspectViewState);
    expect(view.ticks).toBe(120);
    expect(view.elapsed).toBe(2);
    ${has2D ? 'expect(view.actors2D.length).toBe(1);' : ''}
    ${has3D ? 'expect(view.actors3D.length).toBe(1);' : ''}
  });

  it('saves and restores cleanly through JSON', () => {
    const original = runHeadless(60);
    const saved = Snapshot.save(original);
    expect(saved.ok).toBe(true);
    if (!saved.ok) {
      return;
    }

    const serialized = JSON.parse(JSON.stringify(saved.value)) as unknown;
    const restoredRuntime = makeSimulation();
    const restored = Snapshot.restore(restoredRuntime, serialized);
    expect(restored.ok).toBe(true);

    const beforeHash = Snapshot.checksum(original);
    const afterHash = Snapshot.checksum(restoredRuntime);
    expect(beforeHash.ok && afterHash.ok).toBe(true);
    if (beforeHash.ok && afterHash.ok) {
      expect(afterHash.value).toBe(beforeHash.value);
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

function buildReadme(title: string, template: BroughtTemplate): string {
  return `# ${title}

Deterministic ${template === 'mixed' ? '2D + 3D' : template.toUpperCase()} ECS game built with **Brought** (\`@typeonce/ritmo\` + \`pixi.js\` v8 + \`@pixi/3d\` WebGPU-first + Vite 8 + Electron 45).

## Architecture & Headless Simulation Testing

- **\`src/sim/\`**: 100% headless deterministic Ritmo ECS simulation (schemas, components, resources, events, fixed-step \`Clock\`, \`Ops\`, \`Random\`, and Rapier \`-compat\` physics — zero PixiJS, DOM, or GPU imports).
- **\`src/view/\`**: WebGPU-first PixiJS v8 / \`@pixi/3d\` / \`@pixi/sound\` presentation and input capture. Reads simulation state & events without mutating gameplay truth.
- **\`tests/\` (Headless Regression Tests)**: Because \`src/sim/\` and \`src/view/\` are strictly split, AI agents and developers **can and should write or update headless Vitest tests** under \`tests/\` (using \`brought/testing\`: \`verifyDeterminism\`, \`assertSnapshotRoundTrip\`, \`stepFixedTicks\`, plus scripted inputs) whenever adding/changing mechanics, fixing bugs, or refactoring — catching gameplay, physics, save/restore, and determinism regressions immediately via \`pnpm run check\` without needing a browser or GPU.

## Quickstart

\`\`\`sh
pnpm install
pnpm run sync-skills
pnpm run check
\`\`\`

## Scripts

- \`pnpm run dev\` — Start Vite 8 web dev server (WebGPU-first, WebGL2 fallback)
- \`pnpm run dev:desktop\` — Launch Electron 45 desktop shell (borderless fullscreen by default, \`F11\` toggles 1280×720 windowed mode)
- \`pnpm run build\` — Build standalone Web bundle to \`dist-web/\`
- \`pnpm run build:desktop\` — Build Web bundle + package desktop app with \`electron-builder\`
- \`pnpm run build:desktop:unpack\` — Build unpacked desktop directory (\`--dir\`) for fast local smoke verification
- \`pnpm run sync-skills\` — Link official Ritmo, PixiJS / \`@pixi/3d\` / \`@pixi/sound\`, and Brought skills into \`.agents/skills/\`
- \`pnpm run doctor\` — Validate Node, pnpm, TypeScript, locked Ritmo versions, skill links, \`.oxlintrc.json\`, and Electron readiness
- \`pnpm run check\` — Run \`tsc --noEmit\`, \`oxlint --type-aware\`, \`ritmo-devtools lint src/lint.ts\`, and \`vitest run\`

## AI Agents

Read [\`AGENTS.md\`](./AGENTS.md) before modifying any code.
`;
}

function buildAgentsMd(title: string): string {
  return `# ${title} — AI Agent Guide

> **MANDATORY RULE FOR ALL AI AGENTS**: Before designing or implementing any game feature, mechanic, rendering effect, or audio change, you MUST read and follow the official linked agent skills in \`.agents/skills/\` (auto-linked via \`pnpm run sync-skills\`):
> 1. **Brought Engine**: \`.agents/skills/brought/SKILL.md\` and \`node_modules/brought/AGENTS.md\`
> 2. **Ritmo ECS**: \`node_modules/@typeonce/ritmo/SETUP.md\` and \`.agents/skills/ritmo/SKILL.md\` (plus sibling \`ritmo-*\` skills)
> 3. **PixiJS v8 / \`@pixi/3d\` / \`@pixi/sound\`**: \`.agents/skills/pixijs/SKILL.md\`, \`.agents/skills/pixijs-3d/SKILL.md\`, and \`.agents/skills/pixijs-sound/SKILL.md\`

## Non-Negotiable Architecture Rules

1. **Strict ECS Simulation vs. View Split**
   - Put ALL deterministic gameplay state, components, resources, events, and fixed-step systems inside \`src/sim/\`.
   - \`src/sim/\` MUST remain 100% headless (NEVER import \`brought/render\`, \`brought/audio\`, \`brought/electron\`, \`pixi.js\`, \`@pixi/3d\`, \`@pixi/sound\`, or DOM globals).
   - Use Ritmo \`Clock\` (never \`Date.now\` or float \`dt\` timers), \`Ops\` (never \`Math.sin\`/\`cos\`/\`**\`), \`Random\` (never \`Math.random\`), and Zod 4 schemas.
   - Put ALL PixiJS v8 / \`@pixi/3d\` / \`@pixi/sound\` code strictly inside \`src/view/\`.

2. **Headless Simulation Regression Tests (Write on Every Mechanic, Refactor & Bug Fix)**
   - Because \`src/sim/\` and \`src/view/\` are strictly split with zero browser or GPU dependencies, **always write or update headless Vitest tests under \`tests/\`** whenever adding/changing mechanics, refactoring simulation systems, or fixing bugs.
   - Use \`brought/testing\` (\`verifyDeterminism\`, \`assertSnapshotRoundTrip\`, \`stepFixedTicks\`) with scripted inputs (and \`createNoopAudioService()\` from \`brought/core\` when testing audio events) to verify mechanics, physics, save/restore round-trips, and determinism — catching regressions immediately in Node without needing a browser or GPU.

3. **WebGPU Top Priority & Desktop Defaults**
   - WebGPU is top priority everywhere (\`preference: ['webgpu', 'webgl']\`, never \`'canvas'\`).
   - Electron desktop always enables WebGPU out of the box with secure \`brought://\` serving and borderless fullscreen by default (\`F11\` toggles 1280×720 windowed mode).
   - Mount 3D nodes under \`renderer.world3d\` (never clear/hide \`view3d.root\`) and mount 2D HUD under \`renderer.hudLayer\` after \`view3d\`.
   - Use \`BitmapText\` for per-frame counters and pass \`autoUpdate: false\` on animated Pixi/\`@pixi/3d\` actors.

4. **Verification Gate (Run After Every Change)**
   \`\`\`sh
   pnpm run sync-skills
   pnpm run check
   \`\`\`
   \`pnpm run check\` enforces \`tsc --noEmit\`, flat \`.oxlintrc.json\` (all 22 \`ritmo/*\` rules), \`ritmo-devtools lint src/lint.ts\`, and headless Vitest simulation & determinism tests (\`tests/\`).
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
  const template: BroughtTemplate = options.template ?? 'mixed';
  const slug = toSlug(options.name ?? path.basename(projectDir));
  const title = options.name?.trim() || toTitle(slug);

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
    `${JSON.stringify(buildPackageJson(slug, title, options.engine), null, 2)}\n`,
    files,
  );
  writeProjectFile(
    projectDir,
    'pnpm-workspace.yaml',
    `allowBuilds:\n  electron: true\n  electron-winstaller: true\nnodeLinker: hoisted\n`,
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
    `${JSON.stringify(buildBroughtConfig(slug, title), null, 2)}\n`,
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
    `import { defineConfig } from 'vitest/config';\n\nexport default defineConfig({\n  test: {\n    environment: 'node',\n    pool: 'forks',\n    include: ['tests/**/*.test.ts'],\n  },\n});\n`,
    files,
  );
  writeProjectFile(
    projectDir,
    'electron-builder.yml',
    buildElectronBuilderYml(slug, title),
    files,
  );
  writeProjectFile(projectDir, 'index.html', buildIndexHtml(title), files);
  writeProjectFile(
    projectDir,
    '.gitignore',
    `node_modules\ndist-web\nrelease\n.agents/skills/\n.replays/\n*.tsbuildinfo\n`,
    files,
  );
  writeProjectFile(projectDir, 'src/sim/schema.ts', buildSimSchema(template), files);
  writeProjectFile(projectDir, 'src/sim/systems.ts', buildSimSystems(template), files);
  writeProjectFile(projectDir, 'src/sim/index.ts', buildSimIndex(template), files);
  writeProjectFile(projectDir, 'src/view/index.ts', buildViewIndex(template, title), files);
  writeProjectFile(projectDir, 'src/lint.ts', buildLintEntry(), files);
  writeProjectFile(projectDir, 'src/main.ts', buildMainEntry(), files);
  writeProjectFile(projectDir, 'tests/sim.test.ts', buildSimTest(template), files);
  writeProjectFile(projectDir, 'README.md', buildReadme(title, template), files);
  writeProjectFile(projectDir, 'AGENTS.md', buildAgentsMd(title), files);

  return {
    projectDir,
    slug,
    title,
    template,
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
  console.log('  pnpm run dev:desktop    # Electron 45 (WebGPU + Borderless Fullscreen, F11 toggle)');
  return 0;
}
