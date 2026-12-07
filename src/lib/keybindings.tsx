/**
 * Keybinding Registry Library
 *
 * Provides a data-driven keybinding system with auto-generated help overlay.
 * Features:
 * - Register keybindings as objects with key, description, and handler
 * - Automatic event listener setup
 * - Automatic "exo keystroke" notification on every fired binding
 * - Auto-generated help overlay with '?' key
 * - Context-aware filtering (skips INPUT/TEXTAREA elements)
 *
 * This library is standalone: it has no imports. Feedback banners go through
 * a pluggable notifier (see setNotifier) and default to silent. Every banner
 * carries a tag under `keystroke` so a host can mute them as a family:
 * `keystroke.fired[.<context>]`, `keystroke.pending`, `keystroke.pass-through`.
 */

/** Handle to an on-screen notification, so the registry can retract it. */
export interface NotifierHandle {
    dismiss: () => void;
}

/**
 * Where the registry's feedback banners go (fired keystrokes, pending
 * sequences, pass-through). `markdown` is a small subset — `code`, **bold**,
 * plain text, newlines — that the host may render or strip as it likes.
 */
export interface KeybindingNotifier {
    show(opts: {
        /** Dotted hierarchical name of the banner's kind; see BANNER_TAG. */
        tag: string;
        markdown: string;
        duration?: number;
        onDismiss?: () => void;
    }): NotifierHandle | null;
}

// The tags the registry's banners carry, all under one root so a host can
// mute them together. A fired binding's tag ends with its context slug
// (`keystroke.fired.github-pr-review`) so one site's announcements can be
// muted without the others'.
const BANNER_TAG = {
    fired: 'keystroke.fired',
    pending: 'keystroke.pending',
    passThrough: 'keystroke.pass-through',
} as const;

/** A help-overlay context as a tag segment: lowercase, runs of anything else become one dash. */
function tagSegment(context: string): string {
    return context
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

// Inline-code markdown span, e.g. `gg`.
const code = (text: string): string => `\`${text}\``;

// The help overlay's own palettes — the library styles itself and follows
// the system theme (prefers-color-scheme). The overlay's z-index is 999999;
// notifiers that should stay visible above it (the exo toast container does)
// must sit higher.
const HELP_PALETTES = {
    light: {
        backdrop: 'hsla(0, 0%, 0%, 0.85)',
        panelShadow: '0 4px 24px hsla(0, 0%, 0%, 0.3)',
        panelBg: 'hsla(0, 0%, 100%, 1)',
        title: 'hsla(0, 0%, 10%, 1)',
        contextHeader: 'hsla(0, 0%, 40%, 1)',
        rowSeparator: 'hsla(0, 0%, 94%, 1)',
        rowHover: 'hsla(0, 0%, 0%, 0.07)',
        rowSelected: 'hsla(211, 100%, 50%, 0.14)',
        text: 'hsla(0, 0%, 20%, 1)',
        kbdBg: 'hsla(0, 0%, 93%, 1)',
        kbdBorder: 'hsla(0, 0%, 82%, 1)',
        hint: 'hsla(0, 0%, 60%, 1)',
    },
    dark: {
        backdrop: 'hsla(0, 0%, 0%, 0.85)',
        panelShadow: '0 4px 24px hsla(0, 0%, 0%, 0.6)',
        panelBg: 'hsla(0, 0%, 13%, 1)',
        title: 'hsla(0, 0%, 95%, 1)',
        contextHeader: 'hsla(0, 0%, 65%, 1)',
        rowSeparator: 'hsla(0, 0%, 24%, 1)',
        rowHover: 'hsla(0, 0%, 100%, 0.08)',
        rowSelected: 'hsla(211, 100%, 60%, 0.22)',
        text: 'hsla(0, 0%, 88%, 1)',
        kbdBg: 'hsla(0, 0%, 24%, 1)',
        kbdBorder: 'hsla(0, 0%, 36%, 1)',
        hint: 'hsla(0, 0%, 55%, 1)',
    },
} as const;

// The class the keyboard-navigation selection carries. Shared with the row
// hover handler, which must not wipe the selected row's highlight.
const HELP_SELECTED_CLASS = 'exo-help-selected';

// Overlay layout: widen into more columns before ever scrolling.
const HELP_COLUMN_WIDTH = 340;
const HELP_COLUMN_GAP = 40;
const HELP_PANEL_PADDING = 24; // each side
// One constant feeds both the panel's CSS max-width and the JS column
// budget, so the two width caps cannot drift.
const HELP_PANEL_VIEWPORT_FRACTION = 0.9;

const INPUT_TAG_NAMES = ['INPUT', 'TEXTAREA'] as const;

function isTypingInInputField(target: HTMLElement): boolean {
    return INPUT_TAG_NAMES.some((tag) => target.tagName === tag) || target.isContentEditable;
}

/**
 * Run a callback after the next paint. Lets the keystroke toast render before a
 * handler that navigates away tears down the page. Falls back to setTimeout
 * where requestAnimationFrame is unavailable.
 */
function afterNextPaint(fn: () => void): void {
    if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => window.requestAnimationFrame(fn));
    } else {
        setTimeout(fn, 0);
    }
}

export interface Keybinding {
    // Exactly one of key/sequence. A sequence step is written like a
    // signature: a plain key ('g') or modifier-prefixed ('shift+g'). Escape
    // is reserved (it closes the help overlay) and cannot be a step.
    key?: string;
    sequence?: string[];
    description: string;
    handler: () => void;
    modifiers?: {
        ctrl?: boolean;
        shift?: boolean;
        alt?: boolean;
        meta?: boolean;
    };
    context?: string; // Optional grouping context (e.g., "GitHub", "Docs")
    // Bindings of one context sharing a helpGroup show in the help overlay
    // as a single row named by it, where the first member sits; clicking
    // that row expands it into the members' own rows (and collapses again).
    // For families like "view 1..9" that would otherwise flood the overlay.
    helpGroup?: string;
    // Only intercept the keystroke while this returns true; otherwise it
    // falls through to the page untouched. For bindings that dismiss things:
    // the key stays free until there is something to dismiss.
    when?: () => boolean;
    // Skip the "exo keystroke" notification when fired. For handlers that
    // dismiss notifications — announcing one would defeat the point.
    silent?: boolean;
}

// How long a pending sequence waits for its next keystroke.
export const SEQUENCE_TTL_MS = 1_200;

// Joins the per-keystroke signatures of a sequence. A single-key signature
// never contains a space (the Space key itself is not bindable this way).
const SEQUENCE_SEPARATOR = ' ';

// Parse a sequence step ('g', 'shift+g', 'ctrl+x') into binding parts.
function parseStep(step: string): {key: string; modifiers: Keybinding['modifiers']} {
    const tokens = step.split('+');
    const key = tokens.pop() || '+';
    const modifiers: Keybinding['modifiers'] = {};
    for (const token of tokens) {
        const name = token.toLowerCase();
        if (name === 'ctrl') modifiers.ctrl = true;
        if (name === 'shift') modifiers.shift = true;
        if (name === 'alt') modifiers.alt = true;
        if (name === 'meta') modifiers.meta = true;
    }
    return {key, modifiers};
}

// The "quote next keystroke" prefix: after it, the next key is passed straight
// to the page instead of being handled by exo. Outside input fields (where we
// don't listen anyway), Ctrl+V has no native effect, so it's free to reuse.
const PASS_THROUGH_PREFIX = 'ctrl+v';

// How long the armed pass-through waits for its key before auto-disarming.
const PASS_THROUGH_TTL_MS = 100_000;

// Lone modifier keydowns (e.g. the Shift in '?' = Shift+Slash). They must not
// consume the one-shot pass-through — we wait for the actual key.
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph']);

// Derive the {key, modifiers} a keydown maps to — shared by lookup and display.
// For non-letter keys (like ? ! @ #) shift is implicit in the character itself,
// so only treat shift as an explicit modifier for letters (a-z).
function eventBindingParts(event: KeyboardEvent): Pick<Keybinding, 'key' | 'modifiers'> {
    const isLetter = /^[a-zA-Z]$/.test(event.key);
    return {
        key: event.key,
        modifiers: {
            ctrl: event.ctrlKey,
            shift: isLetter && event.shiftKey,
            alt: event.altKey,
            meta: event.metaKey,
        },
    };
}

export class KeybindingRegistry {
    private keybindings: Map<string, Keybinding> = new Map();
    private helpOverlay: HTMLElement | null = null;
    private keydownHandler: ((event: KeyboardEvent) => void) | null = null;
    private notifier: KeybindingNotifier | null = null;
    // Armed by PASS_THROUGH_PREFIX, consumed by next key. The arm IS its
    // banner/timer handle: armed ⇔ non-null, and dismissing it disarms.
    private passThroughArm: NotifierHandle | null = null;
    private helpCloseHandler: ((event?: Event) => void) | null = null;
    private helpResizeHandler: (() => void) | null = null;
    // Every proper prefix of a registered sequence, as a joined signature.
    private sequencePrefixes: Set<string> = new Set();
    private pendingSteps: string[] = []; // signatures typed toward a sequence
    private pendingToast: NotifierHandle | null = null;

    // The registry's own bindings, kept by object (not by current map value)
    // so clear() restores them even after a page module overrode a signature.
    private builtins: Array<[string, Keybinding]> = [];

    constructor() {
        // Auto-register the help keybindings
        this.register({
            key: '?',
            description: 'Show this help overlay',
            handler: () => this.showHelp(),
            context: 'Global',
        });
        this.register({
            key: 'q',
            description: 'Close the help overlay',
            handler: () => this.hideHelp(),
            context: 'Global',
            when: () => this.helpOverlay !== null,
            silent: true,
        });
        this.builtins = Array.from(this.keybindings.entries());
    }

    /**
     * Register a keybinding
     */
    register(keybinding: Keybinding): void {
        if (!keybinding.sequence?.length && !keybinding.key) {
            console.error('[exo keybindings] a binding needs a key or a sequence', keybinding);
            return;
        }
        if (keybinding.sequence?.some((step) => parseStep(step).key.toLowerCase() === 'escape')) {
            console.error('[exo keybindings] Escape cannot be a sequence step', keybinding);
            return;
        }
        if (
            keybinding.sequence?.some(
                (step) => this.getKeySignature(parseStep(step)) === PASS_THROUGH_PREFIX,
            )
        ) {
            console.error(
                '[exo keybindings] ctrl+v is reserved for pass-through and cannot be a sequence step',
                keybinding,
            );
            return;
        }
        this.keybindings.set(this.bindingSignature(keybinding), keybinding);
        this.reindexSequences();
    }

    /**
     * Register multiple keybindings at once
     */
    registerAll(keybindings: Keybinding[]): void {
        keybindings.forEach((kb) => this.register(kb));
    }

    /**
     * Unregister a keybinding
     */
    unregister(key: string, modifiers?: Keybinding['modifiers']): void {
        const signature = this.getKeySignature({key, modifiers} as Keybinding);
        this.keybindings.delete(signature);
        this.reindexSequences();
    }

    unregisterSequence(sequence: string[]): void {
        this.keybindings.delete(this.bindingSignature({sequence} as Keybinding));
        this.reindexSequences();
    }

    /**
     * Start listening for keybindings
     */
    listen(): void {
        if (this.keydownHandler) {
            return; // Already listening
        }

        this.keydownHandler = (event: KeyboardEvent) => {
            const parts = eventBindingParts(event);
            const signature = this.getKeySignature(parts);

            // A prior prefix armed this keystroke: let it reach the page
            // untouched (no preventDefault/stop), consuming the one-shot arm.
            // Checked before the input-field skip — a key typed into an input
            // has already gone to the page, so it consumes the arm too.
            if (this.passThroughArm) {
                // A lone modifier (e.g. the Shift in '?') passes through but
                // must not consume the arm — wait for the actual key.
                if (MODIFIER_KEYS.has(event.key)) {
                    return;
                }
                const passed = this.formatKeybinding(parts);
                this.disarmPassThrough();
                this.notify(BANNER_TAG.passThrough, `passed ${code(passed)} to the page`);
                return;
            }

            // Skip if user is typing in an input field. The key went to the
            // field, so it also breaks any pending sequence.
            if (isTypingInInputField(event.target as HTMLElement)) {
                this.resetPendingSequence();
                return;
            }

            // The prefix itself: arm the next keystroke to pass through, and show
            // a banner toast that stays until consumed or the TTL expires (which
            // also disarms, via onDismiss). Pass-through and a pending sequence
            // are mutually exclusive modes.
            if (signature === PASS_THROUGH_PREFIX) {
                this.resetPendingSequence();
                event.preventDefault();
                event.stopImmediatePropagation();
                // The banner IS the arm and its countdown IS the disarm
                // clock — pausing the banner genuinely holds the arm open.
                this.passThroughArm = this.showTtlBanner(
                    BANNER_TAG.passThrough,
                    '**pass-through** — next key goes to the page',
                    PASS_THROUGH_TTL_MS,
                    () => this.disarmPassThrough(),
                );
                return;
            }

            // Continue a pending sequence: fire on an exact match, extend on a
            // prefix, otherwise abandon it and treat this keystroke as fresh.
            if (this.pendingSteps.length > 0) {
                if (MODIFIER_KEYS.has(event.key)) {
                    return;
                }
                const candidate = [...this.pendingSteps, signature];
                const candidateSignature = candidate.join(SEQUENCE_SEPARATOR);
                const sequenceBinding = this.keybindings.get(candidateSignature);
                if (sequenceBinding && this.isActive(sequenceBinding)) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    this.resetPendingSequence();
                    this.fire(sequenceBinding);
                    return;
                }
                if (this.hasActivePrefix(candidateSignature)) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    this.setPendingSequence(candidate);
                    return;
                }
                this.resetPendingSequence();
            }

            const keybinding = this.keybindings.get(signature);
            if (keybinding && this.isActive(keybinding)) {
                // Capture phase + stopImmediatePropagation so our shortcut wins
                // over the host page's own handlers (e.g. GitHub's 'c' hotkey).
                event.preventDefault();
                event.stopImmediatePropagation();
                this.fire(keybinding);
                return;
            }

            // Start a sequence. Checked after the single-binding lookup, so a
            // single binding always wins over a same-key sequence prefix.
            if (this.hasActivePrefix(signature)) {
                event.preventDefault();
                event.stopImmediatePropagation();
                this.setPendingSequence([signature]);
            }
        };

        // Capture phase: intercept before the page's bubble-phase listeners.
        document.addEventListener('keydown', this.keydownHandler, true);
    }

    /**
     * Stop listening for keybindings
     */
    unlisten(): void {
        if (this.keydownHandler) {
            document.removeEventListener('keydown', this.keydownHandler, true);
            this.keydownHandler = null;
        }
        this.disarmPassThrough();
        this.resetPendingSequence();
    }

    /**
     * Generate a unique signature for a keybinding
     */
    private getKeySignature(keybinding: Pick<Keybinding, 'key' | 'modifiers'>): string {
        const modifiers = keybinding.modifiers || {};
        const parts: string[] = [];

        if (modifiers.ctrl) parts.push('ctrl');
        if (modifiers.shift) parts.push('shift');
        if (modifiers.alt) parts.push('alt');
        if (modifiers.meta) parts.push('meta');
        parts.push((keybinding.key ?? '').toLowerCase());

        return parts.join('+');
    }

    private bindingSignature(keybinding: Keybinding): string {
        if (keybinding.sequence?.length) {
            return keybinding.sequence
                .map((step) => this.getKeySignature(parseStep(step)))
                .join(SEQUENCE_SEPARATOR);
        }
        return this.getKeySignature(keybinding);
    }

    // A single binding is matched before a sequence can start, so a sequence
    // whose first step collides with a single binding is unreachable.
    private reindexSequences(): void {
        this.sequencePrefixes.clear();
        for (const [signature, keybinding] of this.keybindings) {
            if (!keybinding.sequence?.length) continue;
            const steps = signature.split(SEQUENCE_SEPARATOR);
            for (let i = 1; i < steps.length; i++) {
                this.sequencePrefixes.add(steps.slice(0, i).join(SEQUENCE_SEPARATOR));
            }
        }
        for (const prefix of this.sequencePrefixes) {
            if (!prefix.includes(SEQUENCE_SEPARATOR) && this.keybindings.has(prefix)) {
                console.warn(
                    `[exo keybindings] single binding '${prefix}' shadows a sequence starting with it`,
                );
            }
        }
    }

    private setPendingSequence(steps: string[]): void {
        this.resetPendingSequence();
        this.pendingSteps = steps;
        // The banner IS the TTL: hovering it genuinely holds the window
        // open, and its dismissal — countdown, click, or reset — expires
        // the pending sequence.
        this.pendingToast = this.showTtlBanner(
            BANNER_TAG.pending,
            `**pending** ${code(this.formatSequenceSignatures(steps))} — waiting for the next key`,
            SEQUENCE_TTL_MS,
            () => this.resetPendingSequence(),
        );
    }

    /** Abort any pending sequence and its banner (idempotent). */
    private resetPendingSequence(): void {
        this.pendingSteps = [];
        const toast = this.pendingToast;
        this.pendingToast = null;
        toast?.dismiss();
    }

    /**
     * Route feedback banners (fired keystrokes, pending sequences,
     * pass-through) to `notifier`. Pass null to silence them (the default).
     */
    setNotifier(notifier: KeybindingNotifier | null): void {
        this.notifier = notifier;
    }

    /** A `when`-guarded binding only intercepts while its guard holds. */
    private isActive(keybinding: Keybinding): boolean {
        return !keybinding.when || keybinding.when();
    }

    /**
     * Is `prefix` a live sequence prefix right now? A prefix whose every
     * sequence is `when`-guarded inactive must not swallow keystrokes.
     */
    private hasActivePrefix(prefix: string): boolean {
        if (!this.sequencePrefixes.has(prefix)) return false;
        const prefixWithSeparator = prefix + SEQUENCE_SEPARATOR;
        for (const [signature, keybinding] of this.keybindings) {
            if (!keybinding.sequence?.length) continue;
            if (signature.startsWith(prefixWithSeparator) && this.isActive(keybinding)) {
                return true;
            }
        }
        return false;
    }

    /** Announce (unless silent) and run a binding, deferring past the next paint. */
    private fire(keybinding: Keybinding): void {
        if (!keybinding.silent) {
            this.announce(keybinding);
        }
        // Defer the handler past the next paint so the notification is
        // visible even when the handler navigates to another page.
        afterNextPaint(keybinding.handler);
    }

    /**
     * Show a notification. Best-effort: a missing notifier or a rendering
     * failure must never block the keystroke that triggered it.
     */
    private notify(
        tag: string,
        markdown: string,
        opts: {duration?: number; onDismiss?: () => void} = {},
    ): NotifierHandle | null {
        try {
            return this.notifier?.show({tag, markdown, ...opts}) ?? null;
        } catch (err) {
            console.error('[exo keybindings] failed to show notification', err);
            return null;
        }
    }

    /**
     * Start a TTL carried by the notifier banner itself: the visible
     * countdown IS the clock (pausing the banner pauses the expiry), and
     * dismissal — countdown end, click, or the returned handle — runs
     * `onExpire` exactly once. When no banner can carry it (no notifier, or
     * show threw), a bare timer keeps the expiry so state never sticks.
     */
    private showTtlBanner(
        tag: string,
        markdown: string,
        ttlMs: number,
        onExpire: () => void,
    ): NotifierHandle {
        const banner = this.notify(tag, markdown, {duration: ttlMs, onDismiss: onExpire});
        if (banner) return banner;
        const timer = window.setTimeout(onExpire, ttlMs);
        return {
            dismiss: () => {
                window.clearTimeout(timer);
                onExpire();
            },
        };
    }

    /** Disarm pass-through, retiring its banner/timer (idempotent). */
    private disarmPassThrough(): void {
        const arm = this.passThroughArm;
        this.passThroughArm = null;
        arm?.dismiss();
    }

    /**
     * Show the "exo keystroke" toast for a fired binding. The keystroke is
     * rendered as an inline code chip so it reads as an interpolated value, not
     * part of the static template; the description follows when provided.
     */
    private announce(keybinding: Keybinding): void {
        const lines = [`exo keystroke ${code(this.formatKeybinding(keybinding))}`];
        if (keybinding.description) {
            lines.push(keybinding.description);
        }

        const context = keybinding.context ? tagSegment(keybinding.context) : '';
        const tag = context ? `${BANNER_TAG.fired}.${context}` : BANNER_TAG.fired;
        this.notify(tag, lines.join('\n'));
    }

    /**
     * Format a keybinding for display
     */
    private formatKeybinding(
        keybinding: Pick<Keybinding, 'key' | 'modifiers' | 'sequence'>,
    ): string {
        if (keybinding.sequence?.length) {
            return this.formatSequenceSignatures(
                keybinding.sequence.map((step) => this.getKeySignature(parseStep(step))),
            );
        }

        const key = keybinding.key ?? '';
        const modifiers = keybinding.modifiers || {};
        // A shifted letter paints both the modifier and the capital —
        // '⇧ + G', '⌘ + ⇧ + C'. Redundant, deliberately so.
        const isShiftedLetter = Boolean(modifiers.shift) && /^[a-zA-Z]$/.test(key);
        const parts: string[] = [];

        if (modifiers.ctrl) parts.push('Ctrl');
        if (modifiers.alt) parts.push('Alt');
        if (modifiers.meta) parts.push('⌘');
        if (modifiers.shift) parts.push('⇧');
        parts.push(isShiftedLetter ? key.toUpperCase() : key);

        return parts.join(' + ');
    }

    // 'g g' renders as 'gg'; steps that need more than one character keep a
    // space between them ('Ctrl + V g').
    private formatSequenceSignatures(stepSignatures: string[]): string {
        const parts = stepSignatures.map((signature) =>
            this.formatKeybinding(parseStep(signature)),
        );
        return parts.every((part) => part.length === 1) ? parts.join('') : parts.join(' ');
    }

    /**
     * Show the help overlay
     */
    showHelp(): void {
        if (this.helpOverlay) {
            return; // Already showing
        }

        const colors =
            HELP_PALETTES[
                window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light'
            ];

        // Group keybindings by context
        const grouped = new Map<string, Keybinding[]>();
        this.keybindings.forEach((kb) => {
            const context = kb.context || 'Other';
            if (!grouped.has(context)) {
                grouped.set(context, []);
            }
            grouped.get(context)!.push(kb);
        });

        // Create overlay
        this.helpOverlay = document.createElement('div');
        this.helpOverlay.id = 'exo-help-overlay';
        this.helpOverlay.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: ${colors.backdrop};
      z-index: 999999;
      display: flex;
      align-items: center;
      justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    `;

        // Create the panel
        const panel = document.createElement('div');
        panel.id = 'exo-help-panel';
        panel.style.cssText = `
      background: ${colors.panelBg};
      border-radius: 8px;
      padding: ${HELP_PANEL_PADDING}px;
      max-width: ${HELP_PANEL_VIEWPORT_FRACTION * 100}vw;
      max-height: 80vh;
      overflow-y: auto;
      box-shadow: ${colors.panelShadow};
    `;

        // Add title
        const title = document.createElement('h2');
        title.textContent = 'Keyboard Shortcuts';
        title.style.cssText = `
      margin: 0 0 20px 0;
      font-size: 24px;
      font-weight: 600;
      color: ${colors.title};
    `;
        panel.appendChild(title);

        // A real <input> so typing narrows the rows without the registry's
        // capture-phase handler firing page or registry bindings: it skips
        // INPUT targets (isTypingInInputField), so keystrokes land here.
        const filter = document.createElement('input');
        filter.id = 'exo-help-filter';
        filter.type = 'search';
        filter.placeholder = 'Filter shortcuts… ("G" = exact key case)';
        filter.setAttribute('aria-label', 'Filter shortcuts');
        filter.autocomplete = 'off';
        filter.style.cssText = `
      display: block;
      width: 100%;
      box-sizing: border-box;
      margin: 0 0 12px 0;
      padding: 8px 10px;
      font-family: inherit;
      font-size: 14px;
      color: ${colors.text};
      background: ${colors.kbdBg};
      border: 1px solid ${colors.kbdBorder};
      border-radius: 6px;
      outline: none;
    `;
        panel.appendChild(filter);

        // Context groups flow into CSS columns; each group stays whole.
        const groups = document.createElement('div');
        groups.id = 'exo-help-groups';
        groups.style.cssText = `
      column-gap: ${HELP_COLUMN_GAP}px;
      max-width: 100%;
    `;
        panel.appendChild(groups);

        const rowBindings = new Map<HTMLElement, Keybinding>();

        // The finder's index: every rendered row and helpGroup with the text
        // its visibility is matched against, kept per context so a query can
        // hide a whole context whose rows all fall away.
        interface HelpRowEntry {
            row: HTMLElement;
            kb: Keybinding;
            search: string;
            keyText: string;
        }
        interface HelpGroupEntry {
            name: string;
            header: HTMLElement;
            members: HTMLElement;
            rows: HelpRowEntry[];
            search: string;
            keyText: string;
        }
        interface HelpContextEntry {
            group: HTMLElement;
            rows: HelpRowEntry[];
            helpGroups: HelpGroupEntry[];
        }
        const contextEntries: HelpContextEntry[] = [];
        const searchText = (...parts: string[]): string => parts.join(' ').toLowerCase();
        // Spoken aliases for each modifier the library renders as a glyph, so
        // the finder matches "Shift G" against `⇧ + G`; all four together
        // read as Hyper. Key names are already in the formatted key.
        const modifierWords = (kb: Keybinding): string => {
            const modifiers = kb.modifiers ?? {};
            const words = [
                ...(modifiers.ctrl ? ['ctrl', 'control'] : []),
                ...(modifiers.alt ? ['alt', 'option'] : []),
                ...(modifiers.meta ? ['meta', 'cmd', 'command'] : []),
                ...(modifiers.shift ? ['shift'] : []),
            ];
            if (modifiers.ctrl && modifiers.alt && modifiers.meta && modifiers.shift) {
                words.push('hyper');
            }
            return words.join(' ');
        };

        // Add keybindings grouped by context
        grouped.forEach((keybindings, context) => {
            // The group may fragment across columns (a page with one big
            // group must still be able to spread); rows never split, and the
            // header sticks with its first row.
            const group = document.createElement('div');
            const contextEntry: HelpContextEntry = {group, rows: [], helpGroups: []};

            // Add context header
            const contextHeader = document.createElement('h3');
            contextHeader.textContent = context;
            contextHeader.style.cssText = `
        margin: 16px 0 8px 0;
        font-size: 14px;
        font-weight: 600;
        color: ${colors.contextHeader};
        text-transform: uppercase;
        letter-spacing: 0.5px;
        break-inside: avoid;
        break-after: avoid;
      `;
            group.appendChild(contextHeader);

            const makeRow = (className: string, description: string, keys: string) => {
                const row = document.createElement('div');
                row.className = className;
                row.style.cssText = `
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 8px;
          margin: 0 -8px;
          border-radius: 4px;
          border-bottom: 1px solid ${colors.rowSeparator};
          user-select: none;
          break-inside: avoid;
          transition: background 0.1s ease;
        `;

                const desc = document.createElement('span');
                desc.textContent = description;
                desc.style.cssText = `
          flex: 1;
          color: ${colors.text};
          font-size: 14px;
        `;

                const keyDisplay = document.createElement('kbd');
                keyDisplay.textContent = keys;
                keyDisplay.style.cssText = `
          background: ${colors.kbdBg};
          border: 1px solid ${colors.kbdBorder};
          border-radius: 4px;
          padding: 4px 8px;
          font-family: 'Monaco', 'Courier New', monospace;
          font-size: 12px;
          color: ${colors.text};
          white-space: nowrap;
          margin-left: 16px;
        `;

                row.appendChild(desc);
                row.appendChild(keyDisplay);
                row.addEventListener('mouseleave', () => {
                    row.style.background = row.classList.contains(HELP_SELECTED_CLASS)
                        ? colors.rowSelected
                        : 'transparent';
                });
                return row;
            };

            // A help group's rows: its collapsed header and the hidden list
            // of member rows right below it, created at the first member.
            const helpGroups = new Map<string, HelpGroupEntry>();
            const membersOf = (name: string) => keybindings.filter((kb) => kb.helpGroup === name);

            // Add keybindings for this context
            keybindings.forEach((kb) => {
                const keys = this.formatKeybinding(kb);
                const row = makeRow('exo-help-row', kb.description, keys);
                rowBindings.set(row, kb);
                const rowEntry: HelpRowEntry = {
                    row,
                    kb,
                    search: searchText(kb.description, modifierWords(kb), keys, context),
                    keyText: keys,
                };

                // The same predicate the click handler uses decides the
                // affordance at hover time (guards are dynamic): what
                // highlights is exactly what clicks. Activation itself is
                // delegated to the overlay's click handler so clicks on the
                // row's children count too.
                row.addEventListener('mouseenter', () => {
                    const active = this.isActive(kb);
                    row.style.cursor = active ? 'pointer' : 'default';
                    row.style.background = active ? colors.rowHover : 'transparent';
                });

                const name = kb.helpGroup;
                if (!name) {
                    group.appendChild(row);
                    contextEntry.rows.push(rowEntry);
                    return;
                }
                let helpGroup = helpGroups.get(name);
                if (!helpGroup) {
                    const all = membersOf(name);
                    const memberKeys = all.map((member) => this.formatKeybinding(member));
                    const header = makeRow(
                        'exo-help-group',
                        `▸ ${name}`,
                        memberKeys.length > 1
                            ? `${memberKeys[0]} … ${memberKeys[memberKeys.length - 1]}`
                            : memberKeys[0],
                    );
                    header.setAttribute('aria-expanded', 'false');
                    // Expanding always works, whatever the members' guards.
                    header.addEventListener('mouseenter', () => {
                        header.style.cursor = 'pointer';
                        header.style.background = colors.rowHover;
                    });
                    const members = document.createElement('div');
                    members.className = 'exo-help-group-members';
                    members.style.cssText = 'display: none; padding-left: 16px;';
                    group.appendChild(header);
                    group.appendChild(members);
                    helpGroup = {
                        name,
                        header,
                        members,
                        rows: [],
                        search: searchText(name, memberKeys.join(' '), context),
                        keyText: memberKeys.join(' '),
                    };
                    helpGroups.set(name, helpGroup);
                    contextEntry.helpGroups.push(helpGroup);
                }
                helpGroup.members.appendChild(row);
                helpGroup.rows.push(rowEntry);
            });

            groups.appendChild(group);
            contextEntries.push(contextEntry);
        });

        // Case-insensitive, token-based subsequence match: each whitespace-
        // separated token must appear in order (fzf-style) somewhere in the
        // haystack, but tokens may match in any order, so "spinnaker shift g"
        // and "shift g" both find the same row.
        const matchesToken = (haystack: string, token: string): boolean => {
            let index = 0;
            for (let i = 0; i < haystack.length; i += 1) {
                if (haystack[i] === token[index]) {
                    index += 1;
                    if (index === token.length) return true;
                }
            }
            return false;
        };
        interface FilterToken {
            text: string;
            exact: boolean;
        }
        // Tokenize a query: whitespace separates tokens; a token that starts
        // with `"` runs to the next `"` (or the end, so it filters live while
        // typing) and is an exact, case-sensitive key match; everything else
        // is a lowercased fuzzy token.
        const tokenize = (raw: string): FilterToken[] => {
            const tokens: FilterToken[] = [];
            let i = 0;
            while (i < raw.length) {
                const char = raw[i];
                if (char === ' ' || char === '\t' || char === '\n') {
                    i += 1;
                    continue;
                }
                if (char === '"') {
                    i += 1;
                    const start = i;
                    while (i < raw.length && raw[i] !== '"') i += 1;
                    const text = raw.slice(start, i);
                    if (i < raw.length) i += 1; // consume the closing quote
                    if (text) tokens.push({text, exact: true});
                    continue;
                }
                const start = i;
                while (i < raw.length && !/\s/.test(raw[i])) i += 1;
                const text = raw.slice(start, i);
                if (text) tokens.push({text: text.toLowerCase(), exact: false});
            }
            return tokens;
        };
        const matches = (search: string, keyText: string, tokens: FilterToken[]): boolean =>
            tokens.every((token) =>
                token.exact ? keyText.includes(token.text) : matchesToken(search, token.text),
            );

        // A row is visible when neither it nor an ancestor up to `groups`
        // carries display:none.
        const isShown = (element: HTMLElement): boolean => {
            let node: HTMLElement | null = element;
            while (node) {
                if (node.style.display === 'none') return false;
                if (node === groups) return true;
                node = node.parentElement;
            }
            return true;
        };

        const setGroupLabel = (entry: HelpGroupEntry, expanded: boolean): void => {
            entry.header.setAttribute('aria-expanded', String(expanded));
            const label = entry.header.querySelector('span');
            if (label?.textContent) {
                label.textContent = `${expanded ? '▾' : '▸'}${label.textContent.slice(1)}`;
            }
        };

        // Keyboard navigation: one row is "selected"; Tab / Shift+Tab and
        // ArrowDown / ArrowUp move it, Enter runs it, and focus never leaves
        // the filter so typing keeps working. A helpGroup header is not a
        // stop — moving onto a collapsed group's member expands it like a click.
        let selected: HTMLElement | null = null;

        const paintRow = (row: HTMLElement, isSelected: boolean): void => {
            row.classList.toggle(HELP_SELECTED_CLASS, isSelected);
            row.style.background = isSelected ? colors.rowSelected : 'transparent';
            row.style.outline = isSelected ? `1px solid ${colors.kbdBorder}` : '';
            row.style.outlineOffset = isSelected ? '-1px' : '';
        };

        const selectRow = (row: HTMLElement | null): void => {
            if (selected === row) return;
            if (selected) paintRow(selected, false);
            selected = row;
            if (!selected) return;
            paintRow(selected, true);
            if (typeof selected.scrollIntoView === 'function') {
                selected.scrollIntoView({block: 'nearest'});
            }
        };

        // A row is a navigation stop when it maps to an active binding and is
        // shown — or hidden only by a collapsed helpGroup (which moving onto
        // it expands). Rows the filter hides, and guard-false rows, are out.
        const isStop = (row: HTMLElement): boolean => {
            const kb = rowBindings.get(row);
            if (!kb || !this.isActive(kb)) return false;
            if (isShown(row)) return true;
            if (row.style.display === 'none') return false;
            const members = row.closest<HTMLElement>('.exo-help-group-members');
            if (!members || members.style.display !== 'none') return false;
            const header = members.previousElementSibling;
            if (!(header instanceof HTMLElement) || header.style.display === 'none') return false;
            const contextGroup = members.parentElement;
            return contextGroup !== null && contextGroup.style.display !== 'none';
        };

        const stops = (): HTMLElement[] =>
            Array.from(groups.querySelectorAll<HTMLElement>('.exo-help-row')).filter(isStop);

        const expandGroupFor = (row: HTMLElement): void => {
            const members = row.closest<HTMLElement>('.exo-help-group-members');
            if (!members || members.style.display !== 'none') return;
            const header = members.previousElementSibling;
            if (!(header instanceof HTMLElement)) return;
            header.setAttribute('aria-expanded', 'true');
            members.style.display = 'block';
            const label = header.querySelector('span');
            if (label?.textContent) {
                label.textContent = `▾${label.textContent.slice(1)}`;
            }
            this.fitHelpColumns(panel, groups);
        };

        const moveSelection = (delta: number): void => {
            const list = stops();
            if (list.length === 0) {
                selectRow(null);
                return;
            }
            const current = selected ? list.indexOf(selected) : -1;
            const nextIndex =
                current === -1
                    ? delta > 0
                        ? 0
                        : list.length - 1
                    : (current + delta + list.length) % list.length;
            const next = list[nextIndex];
            expandGroupFor(next);
            selectRow(next);
        };

        const selectFirst = (): void => {
            const list = stops();
            selectRow(list.find((row) => isShown(row)) ?? list[0] ?? null);
        };

        // Toggle display on the rows already built (never rebuild), so the
        // rowBindings map, hover guards and click-to-run keep working.
        const applyFilter = (raw: string): void => {
            const tokens = tokenize(raw);
            contextEntries.forEach((entry) => {
                let anyVisible = false;
                entry.rows.forEach(({row, search, keyText}) => {
                    const visible = matches(search, keyText, tokens);
                    row.style.display = visible ? '' : 'none';
                    if (visible) anyVisible = true;
                });
                entry.helpGroups.forEach((helpGroup) => {
                    if (tokens.length === 0) {
                        helpGroup.header.style.display = '';
                        helpGroup.members.style.display = 'none';
                        setGroupLabel(helpGroup, false);
                        helpGroup.rows.forEach(({row}) => {
                            row.style.display = '';
                        });
                        anyVisible = true;
                        return;
                    }
                    const groupMatches =
                        matches(helpGroup.search, helpGroup.keyText, tokens) ||
                        helpGroup.rows.some(({search, keyText}) =>
                            matches(search, keyText, tokens),
                        );
                    if (!groupMatches) {
                        helpGroup.header.style.display = 'none';
                        helpGroup.members.style.display = 'none';
                        return;
                    }
                    // A match reveals the group expanded, keeping only the
                    // members that match the query.
                    helpGroup.header.style.display = '';
                    helpGroup.members.style.display = 'block';
                    setGroupLabel(helpGroup, true);
                    helpGroup.rows.forEach(({row, search, keyText}) => {
                        row.style.display = matches(search, keyText, tokens) ? '' : 'none';
                    });
                    anyVisible = true;
                });
                entry.group.style.display = anyVisible ? '' : 'none';
            });
            this.fitHelpColumns(panel, groups);
            selectFirst();
        };

        filter.addEventListener('input', () => applyFilter(filter.value));
        filter.addEventListener('keydown', (event) => {
            if (event.key === 'Tab') {
                event.preventDefault();
                moveSelection(event.shiftKey ? -1 : 1);
                return;
            }
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                moveSelection(1);
                return;
            }
            if (event.key === 'ArrowUp') {
                event.preventDefault();
                moveSelection(-1);
                return;
            }
            if (event.key !== 'Enter') return;
            event.preventDefault();
            const selectedKb = selected ? rowBindings.get(selected) : undefined;
            if (selectedKb && this.isActive(selectedKb)) {
                this.hideHelp();
                this.fire(selectedKb);
                return;
            }
            // No selection (e.g. nothing matched): fall back to the first
            // visible active row.
            const first = Array.from(groups.querySelectorAll<HTMLElement>('.exo-help-row')).find(
                (row) => {
                    const kb = rowBindings.get(row);
                    return kb !== undefined && isShown(row) && this.isActive(kb);
                },
            );
            const kb = first ? rowBindings.get(first) : undefined;
            if (!kb) return;
            this.hideHelp();
            this.fire(kb);
        });

        // Add close instruction
        const closeHint = document.createElement('p');
        closeHint.textContent =
            'Tab or ↑↓ to select · Enter to run · click a shortcut to run it · ESC closes';
        closeHint.style.cssText = `
      margin: 20px 0 0 0;
      text-align: center;
      color: ${colors.hint};
      font-size: 12px;
    `;
        panel.appendChild(closeHint);

        this.helpOverlay.appendChild(panel);
        document.body.appendChild(this.helpOverlay);
        filter.focus();
        selectFirst();
        // Fit now and on every resize — the JS column budget follows the
        // same live viewport the panel's CSS max-width already tracks.
        this.fitHelpColumns(panel, groups);
        this.helpResizeHandler = () => this.fitHelpColumns(panel, groups);
        window.addEventListener('resize', this.helpResizeHandler);

        // One delegated click handler for the whole overlay:
        // - a click anywhere inside a row (its text and kbd chip included, and
        //   clicks whose mousedown/mouseup drift retargets within the row)
        //   invokes that binding;
        // - a click on the backdrop closes;
        // - a click elsewhere in the panel is inert — it must never dismiss
        //   the overlay out from under a slightly-missed row click.
        this.helpOverlay.addEventListener('click', (event) => {
            const target = event.target instanceof Element ? event.target : null;
            const groupHeader = target?.closest('.exo-help-group');
            if (groupHeader instanceof HTMLElement) {
                const members = groupHeader.nextElementSibling;
                if (members instanceof HTMLElement) {
                    const expand = groupHeader.getAttribute('aria-expanded') !== 'true';
                    groupHeader.setAttribute('aria-expanded', String(expand));
                    members.style.display = expand ? 'block' : 'none';
                    const label = groupHeader.querySelector('span');
                    if (label?.textContent) {
                        label.textContent = `${expand ? '▾' : '▸'}${label.textContent.slice(1)}`;
                    }
                    this.fitHelpColumns(panel, groups);
                    // Collapsing can hide the selected member; reselect a stop.
                    if (selected && !isShown(selected)) selectFirst();
                }
                filter.focus();
                return;
            }
            const row = target?.closest('.exo-help-row');
            if (row instanceof HTMLElement) {
                const kb = rowBindings.get(row);
                // Guard first: hideHelp mutates state guards may read
                // (the built-in 'q' checks the overlay is open). A guard
                // that flipped since hover repaints the row inert.
                if (!kb || !this.isActive(kb)) {
                    row.style.cursor = 'default';
                    row.style.background = 'transparent';
                    return;
                }
                this.hideHelp();
                this.fire(kb);
                return;
            }
            if (!target || !panel.contains(target)) {
                this.hideHelp();
                return;
            }
            // A click elsewhere in the panel is inert; keep the filter focused
            // so keyboard navigation keeps working.
            filter.focus();
        });

        // Close on ESC
        const closeHandler = (event?: Event) => {
            if (event instanceof KeyboardEvent && event.key !== 'Escape') {
                return;
            }
            this.hideHelp();
        };
        document.addEventListener('keydown', closeHandler);

        // Store cleanup handler
        this.helpCloseHandler = closeHandler;
    }

    /**
     * Widen the panel into more columns until nothing scrolls (or the
     * viewport can't fit another column — then one column may scroll).
     * jsdom reports zero layout, so unit tests stay single-column.
     */
    private fitHelpColumns(panel: HTMLElement, groups: HTMLElement): void {
        const usableWidth =
            window.innerWidth * HELP_PANEL_VIEWPORT_FRACTION - HELP_PANEL_PADDING * 2;
        const maxColumns = Math.max(
            1,
            Math.floor((usableWidth + HELP_COLUMN_GAP) / (HELP_COLUMN_WIDTH + HELP_COLUMN_GAP)),
        );

        let columns = 1;
        const apply = () => {
            groups.style.columnCount = String(columns);
            groups.style.width =
                columns === 1
                    ? 'auto'
                    : `${columns * HELP_COLUMN_WIDTH + (columns - 1) * HELP_COLUMN_GAP}px`;
        };
        apply();
        while (columns < maxColumns && panel.scrollHeight > panel.clientHeight) {
            columns += 1;
            apply();
        }
    }

    /**
     * Hide the help overlay
     */
    hideHelp(): void {
        this.resetPendingSequence();
        if (!this.helpOverlay) {
            return;
        }

        if (this.helpCloseHandler) {
            document.removeEventListener('keydown', this.helpCloseHandler);
            this.helpCloseHandler = null;
        }
        if (this.helpResizeHandler) {
            window.removeEventListener('resize', this.helpResizeHandler);
            this.helpResizeHandler = null;
        }

        this.helpOverlay.remove();
        this.helpOverlay = null;
    }

    /**
     * Get all registered keybindings
     */
    getAll(): Keybinding[] {
        return Array.from(this.keybindings.values());
    }

    /**
     * Clear all keybindings (except the registry's own help bindings)
     */
    clear(): void {
        this.keybindings.clear();
        this.builtins.forEach(([signature, binding]) => this.keybindings.set(signature, binding));
        this.reindexSequences();
        this.resetPendingSequence();
        this.disarmPassThrough();
    }
}

// Export a singleton instance
export const keybindings = new KeybindingRegistry();
