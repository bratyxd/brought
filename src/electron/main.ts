import { app } from 'electron';
import { createBroughtDesktopApp, loadBroughtGameConfig } from './index.js';

/**
 * Standalone executable Electron main entry (`brought/electron/main`).
 *
 * Resolves the game's project directory from `BROUGHT_PROJECT_DIR` (dev mode)
 * or `app.getAppPath()` (packaged desktop/Steam app), loads `brought.config.json`,
 * and launches the WebGPU-first, Steam-ready borderless-fullscreen Brought desktop shell.
 */
const projectDir = process.env.BROUGHT_PROJECT_DIR || app.getAppPath();
const gameConfig = loadBroughtGameConfig(projectDir);

export const desktopApp = createBroughtDesktopApp(gameConfig, {
  projectDir,
  devUrl: process.env.BROUGHT_DEV_URL,
});
