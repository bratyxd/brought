/**
 * `brought/liveops` — Traditional OOP Meta & LiveOps layer sitting cleanly
 * ABOVE deterministic Ritmo ECS (`src/sim/`).
 *
 * Never import `brought/liveops` inside `src/sim/`. Cross the simulation
 * boundary exclusively via `LiveOpsSimBridge.prepareRun()` (frozen plain JSON
 * `RunLaunchContext` in) and `LiveOpsSimBridge.commitRunOutcome()` (pure plain
 * `RunOutcome` extracted via Ritmo `Game.Inspector` out).
 */

export * from './clock';
export * from './types';
export * from './schemas';
export * from './utils';
export * from './rewards';
export * from './profile';
export * from './inventory';
export * from './economy';
export * from './events';
export * from './progression';
export * from './remote-config';
export * from './sim-bridge';
export * from './hub';
