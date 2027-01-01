/**
 * Minimal DOM element surface used by {@link mountFatalErrorOverlay} so the zero-WebGL
 * error screen works cleanly in browsers, Electron, and Node DOM-stub tests.
 */
export interface FatalOverlayElementLike {
  id: string;
  textContent: string | null;
  readonly style: { [key: string]: unknown };
  setAttribute(name: string, value: string): void;
  appendChild<T extends FatalOverlayElementLike>(child: T): T;
  remove?(): void;
  readonly parentNode?: { removeChild(child: FatalOverlayElementLike): unknown } | null;
  addEventListener?(type: string, listener: (event?: unknown) => void): void;
  removeEventListener?(type: string, listener: (event?: unknown) => void): void;
  focus?(): void;
}

/**
 * Minimal document factory surface accepted by {@link mountFatalErrorOverlay}.
 */
export interface FatalOverlayDocumentLike {
  createElement(tag: string): FatalOverlayElementLike;
  readonly body?: FatalOverlayElementLike | null;
}

/**
 * Diagnostic metadata displayed inside {@link mountFatalErrorOverlay}.
 */
export interface FatalErrorDiagnostics {
  readonly code?: string;
  readonly backendError?: string;
  readonly isSecureContext?: boolean;
  readonly hasNavigatorGpu?: boolean;
  readonly userAgent?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
}

/**
 * Options for {@link mountFatalErrorOverlay}.
 */
export interface FatalErrorOverlayOptions {
  /** Headline displayed prominently to the player. Defaults to `'Unable to Start Game'`. */
  readonly title?: string;
  /** Error instance or human-readable explanation. */
  readonly error: unknown;
  /** Optional subtitle / actionable recovery guidance. */
  readonly subtitle?: string;
  /** Optional extra diagnostic context. */
  readonly diagnostics?: FatalErrorDiagnostics;
  /** Optional DOM mount container (defaults to `document.body`). */
  readonly container?: FatalOverlayElementLike | null;
  /** Optional DOM document override (defaults to `globalThis.document`). */
  readonly document?: FatalOverlayDocumentLike | null;
  /** Optional reload handler (defaults to `globalThis.location?.reload()`). */
  readonly onReload?: () => void;
  /** Optional save-export handler shown as an `'Export Save'` button when supplied. */
  readonly onExportSave?: () => void | Promise<void>;
  /**
   * Optional save-reset handler shown as a two-step `'Reset Save'` button (requires a
   * second click to confirm so players cannot accidentally wipe saves).
   */
  readonly onResetSave?: () => void | Promise<void>;
  /** Optional custom clipboard copy implementation. */
  readonly onCopyDiagnostics?: (text: string) => void | Promise<void>;
}

/**
 * Live handle returned by {@link mountFatalErrorOverlay}.
 */
export interface FatalErrorOverlayHandle {
  /** Mounted root DOM overlay element, or `null` if no DOM document/container was available. */
  readonly element: FatalOverlayElementLike | null;
  /** Formatted diagnostic report text suitable for bug reports or clipboard export. */
  getDiagnosticsText(): string;
  /** Update the displayed error message and diagnostics text in place. */
  update(error: unknown, diagnostics?: FatalErrorDiagnostics): void;
  /** Remove the overlay cleanly from the DOM. */
  dismiss(): void;
}

function safeJsonStringify(value: unknown, space?: number): string {
  const seen = new WeakSet<object>();
  try {
    const serialized = JSON.stringify(
      value,
      (_key, val: unknown) => {
        if (typeof val === 'bigint') {
          return `${val.toString()}n`;
        }
        if (typeof val === 'object' && val !== null) {
          if (seen.has(val)) {
            return '[Circular]';
          }
          seen.add(val);
        }
        return val;
      },
      space,
    );
    return serialized ?? String(value);
  } catch {
    try {
      return String(value);
    } catch {
      return '[Unserializable]';
    }
  }
}

function formatErrorMessage(error: unknown): {
  readonly message: string;
  readonly stack?: string;
} {
  if (error instanceof Error) {
    return {
      message: error.message || error.name,
      stack: error.stack,
    };
  }
  if (typeof error === 'string') {
    return { message: error };
  }
  return { message: safeJsonStringify(error) };
}

function collectDiagnosticsText(
  title: string,
  error: unknown,
  diagnostics?: FatalErrorDiagnostics,
): string {
  const formatted = formatErrorMessage(error);
  const scope = globalThis as {
    isSecureContext?: boolean;
    navigator?: { gpu?: unknown; userAgent?: string };
  };

  const payload: Record<string, unknown> = {
    title,
    message: formatted.message,
    code: diagnostics?.code ?? 'FATAL_RUNTIME_ERROR',
    backendError: diagnostics?.backendError,
    isSecureContext:
      diagnostics?.isSecureContext ??
      (typeof scope.isSecureContext === 'boolean'
        ? scope.isSecureContext
        : undefined),
    hasNavigatorGpu:
      diagnostics?.hasNavigatorGpu ??
      (typeof scope.navigator === 'object' && scope.navigator !== null
        ? Boolean(scope.navigator.gpu)
        : undefined),
    userAgent: diagnostics?.userAgent ?? scope.navigator?.userAgent,
    extra: diagnostics?.extra,
    stack: formatted.stack,
  };

  try {
    const seen = new WeakSet<object>();
    const serialized = JSON.stringify(
      payload,
      (_key, val: unknown) => {
        if (typeof val === 'bigint') {
          return `${val.toString()}n`;
        }
        if (typeof val === 'object' && val !== null) {
          if (seen.has(val)) {
            return '[Circular]';
          }
          seen.add(val);
        }
        return val;
      },
      2,
    );
    return serialized ?? safeJsonStringify({ ...payload, extra: '[Unserializable]' }, 2);
  } catch {
    return safeJsonStringify({ ...payload, extra: '[Unserializable]' }, 2);
  }
}

function styleButton(
  button: FatalOverlayElementLike,
  variant: 'primary' | 'secondary' | 'danger',
): void {
  button.style.padding = '10px 16px';
  button.style.borderRadius = '6px';
  button.style.border =
    variant === 'danger' ? '1px solid #f87171' : '1px solid #475569';
  button.style.cursor = 'pointer';
  button.style.fontSize = '14px';
  button.style.fontWeight = '600';
  button.style.color = '#f8fafc';
  button.style.background =
    variant === 'primary'
      ? '#2563eb'
      : variant === 'danger'
        ? '#991b1b'
        : '#1e293b';
}

/**
 * Mount a zero-WebGL, zero-PixiJS pure DOM fatal error overlay for unrecoverable
 * WebGPU+WebGL2 initialization failures, corrupt save files, or Ritmo `FixedLoop`
 * `onFailure` crashes.
 *
 * Includes technical diagnostics, optional Reload / Export Save / two-step Reset Save /
 * Copy Diagnostics actions, and degrades safely to a headless diagnostics handle when
 * called in an environment with no `document`.
 */
export function mountFatalErrorOverlay(
  options: FatalErrorOverlayOptions,
): FatalErrorOverlayHandle {
  const title = options.title ?? 'Unable to Start Game';
  let currentError: unknown = options.error;
  let currentDiagnostics: FatalErrorDiagnostics | undefined =
    options.diagnostics;

  const doc =
    options.document ??
    ((globalThis as unknown as { document?: FatalOverlayDocumentLike }).document ??
      null);
  const mountTarget = options.container ?? doc?.body ?? null;

  let root: FatalOverlayElementLike | null = null;
  let messageEl: FatalOverlayElementLike | null = null;
  let detailsPre: FatalOverlayElementLike | null = null;
  const cleanups: Array<() => void> = [];

  const getDiagnosticsText = (): string =>
    collectDiagnosticsText(title, currentError, currentDiagnostics);

  const registerClick = (
    el: FatalOverlayElementLike,
    handler: () => void,
  ): void => {
    if (typeof el.addEventListener === 'function') {
      el.addEventListener('click', handler);
      cleanups.push(() => {
        el.removeEventListener?.('click', handler);
      });
    }
  };

  if (doc !== null && mountTarget !== null) {
    root = doc.createElement('div');
    root.id = 'brought-fatal-error-overlay';
    root.setAttribute('role', 'alertdialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', title);
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.zIndex = '2147483647';
    root.style.display = 'flex';
    root.style.alignItems = 'center';
    root.style.justifyContent = 'center';
    root.style.padding = '24px';
    root.style.background = 'rgba(9, 12, 20, 0.96)';
    root.style.color = '#f8fafc';
    root.style.fontFamily = 'system-ui, -apple-system, Segoe UI, sans-serif';

    const card = doc.createElement('div');
    card.style.maxWidth = '640px';
    card.style.width = '100%';
    card.style.background = '#0f172a';
    card.style.border = '1px solid #334155';
    card.style.borderRadius = '12px';
    card.style.padding = '24px';
    card.style.boxShadow = '0 20px 50px rgba(0, 0, 0, 0.6)';

    const heading = doc.createElement('h1');
    heading.textContent = title;
    heading.style.margin = '0 0 8px 0';
    heading.style.fontSize = '22px';
    card.appendChild(heading);

    if (options.subtitle) {
      const sub = doc.createElement('p');
      sub.textContent = options.subtitle;
      sub.style.margin = '0 0 12px 0';
      sub.style.color = '#94a3b8';
      sub.style.fontSize = '14px';
      card.appendChild(sub);
    }

    messageEl = doc.createElement('p');
    messageEl.textContent = formatErrorMessage(currentError).message;
    messageEl.style.margin = '0 0 16px 0';
    messageEl.style.padding = '12px';
    messageEl.style.background = '#1e293b';
    messageEl.style.borderRadius = '6px';
    messageEl.style.color = '#fecaca';
    messageEl.style.fontSize = '14px';
    card.appendChild(messageEl);

    const actions = doc.createElement('div');
    actions.style.display = 'flex';
    actions.style.flexWrap = 'wrap';
    actions.style.gap = '10px';
    actions.style.marginBottom = '16px';

    const reloadBtn = doc.createElement('button');
    reloadBtn.setAttribute('type', 'button');
    reloadBtn.textContent = 'Reload';
    styleButton(reloadBtn, 'primary');
    registerClick(reloadBtn, () => {
      if (options.onReload !== undefined) {
        options.onReload();
      } else {
        const loc = (globalThis as { location?: { reload?: () => void } })
          .location;
        loc?.reload?.();
      }
    });
    actions.appendChild(reloadBtn);

    if (options.onExportSave !== undefined) {
      const exportBtn = doc.createElement('button');
      exportBtn.setAttribute('type', 'button');
      exportBtn.textContent = 'Export Save';
      styleButton(exportBtn, 'secondary');
      registerClick(exportBtn, () => {
        void options.onExportSave?.();
      });
      actions.appendChild(exportBtn);
    }

    if (options.onResetSave !== undefined) {
      let armed = false;
      const resetBtn = doc.createElement('button');
      resetBtn.setAttribute('type', 'button');
      resetBtn.textContent = 'Reset Save';
      styleButton(resetBtn, 'danger');
      registerClick(resetBtn, () => {
        if (!armed) {
          armed = true;
          resetBtn.textContent = 'Confirm Reset Save';
          return;
        }
        armed = false;
        resetBtn.textContent = 'Save Reset';
        void options.onResetSave?.();
      });
      actions.appendChild(resetBtn);
    }

    const copyBtn = doc.createElement('button');
    copyBtn.setAttribute('type', 'button');
    copyBtn.textContent = 'Copy Diagnostics';
    styleButton(copyBtn, 'secondary');
    registerClick(copyBtn, () => {
      const text = getDiagnosticsText();
      if (options.onCopyDiagnostics !== undefined) {
        void options.onCopyDiagnostics(text);
        copyBtn.textContent = 'Copied';
      } else {
        const clip = (
          globalThis as {
            navigator?: { clipboard?: { writeText?(t: string): Promise<void> } };
          }
        ).navigator?.clipboard;
        if (typeof clip?.writeText === 'function') {
          void clip.writeText(text);
          copyBtn.textContent = 'Copied';
        }
      }
    });
    actions.appendChild(copyBtn);

    card.appendChild(actions);

    detailsPre = doc.createElement('pre');
    detailsPre.textContent = getDiagnosticsText();
    detailsPre.style.margin = '0';
    detailsPre.style.padding = '12px';
    detailsPre.style.maxHeight = '220px';
    detailsPre.style.overflow = 'auto';
    detailsPre.style.background = '#020617';
    detailsPre.style.borderRadius = '6px';
    detailsPre.style.fontSize = '12px';
    detailsPre.style.color = '#cbd5e1';
    card.appendChild(detailsPre);

    root.appendChild(card);
    mountTarget.appendChild(root);
    reloadBtn.focus?.();
  }

  let dismissed = false;

  return {
    element: root,
    getDiagnosticsText,
    update(error: unknown, diagnostics?: FatalErrorDiagnostics): void {
      currentError = error;
      if (diagnostics !== undefined) {
        currentDiagnostics = diagnostics;
      }
      if (messageEl !== null) {
        messageEl.textContent = formatErrorMessage(currentError).message;
      }
      if (detailsPre !== null) {
        detailsPre.textContent = getDiagnosticsText();
      }
    },
    dismiss(): void {
      if (dismissed) {
        return;
      }
      dismissed = true;
      for (const cleanup of cleanups) {
        cleanup();
      }
      cleanups.length = 0;
      if (root !== null) {
        if (typeof root.remove === 'function') {
          root.remove();
        } else if (root.parentNode != null) {
          root.parentNode.removeChild(root);
        }
      }
    },
  };
}
