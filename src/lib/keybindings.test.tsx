import {describe, it, expect, vi, beforeEach, afterEach} from 'vitest';
import {KeybindingRegistry, SEQUENCE_TTL_MS} from '@exo/lib/keybindings';

// The library is notifier-agnostic; tests inject this fake via setNotifier.
const Notifications = {show: vi.fn()};

// Fired handlers are deferred past the next paint (so the toast renders first).
// Flush two animation frames to let a deferred handler run.
const flushFrames = () =>
    new Promise<void>((resolve) =>
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())),
    );

describe('KeybindingRegistry', () => {
    let registry: KeybindingRegistry;

    beforeEach(() => {
        vi.clearAllMocks();
        registry = new KeybindingRegistry();
        registry.setNotifier(Notifications);
        registry.listen();
    });

    afterEach(() => {
        registry.unlisten();
    });

    function pressKey(key: string, opts: {shiftKey?: boolean} = {}) {
        document.dispatchEvent(
            new KeyboardEvent('keydown', {
                key,
                shiftKey: opts.shiftKey ?? false,
                bubbles: true,
            }),
        );
    }

    function pressCtrl(key: string) {
        document.dispatchEvent(new KeyboardEvent('keydown', {key, ctrlKey: true, bubbles: true}));
    }

    function pressModifier(key: string) {
        document.dispatchEvent(new KeyboardEvent('keydown', {key, shiftKey: true, bubbles: true}));
    }

    it('should fire handler for simple key', async () => {
        const handler = vi.fn();
        registry.register({key: 'x', description: 'test', handler});

        pressKey('x');
        await flushFrames();

        expect(handler).toHaveBeenCalledOnce();
    });

    it('displays keys as registered in the help overlay, not uppercased', () => {
        registry.register({
            key: 'e',
            description: 'Toggle',
            handler: vi.fn(),
            context: 'Deploys',
        });
        registry.showHelp();

        const kbds = Array.from(document.querySelectorAll('kbd')).map((el) => el.textContent);
        expect(kbds).toContain('e');
        expect(kbds).not.toContain('E');
        registry.hideHelp();
    });

    it('displays a shifted letter with both the ⇧ prefix and the capital', () => {
        registry.register({
            key: 'G',
            modifiers: {shift: true},
            description: 'Jump',
            handler: vi.fn(),
            context: 'Deploys',
        });
        registry.showHelp();

        const kbds = Array.from(document.querySelectorAll('kbd')).map((el) => el.textContent);
        expect(kbds).toContain('⇧ + G');
        expect(kbds).not.toContain('G');
        registry.hideHelp();
    });

    it('orders modifiers as ⌘ + ⇧ + letter', () => {
        registry.register({
            key: 'c',
            modifiers: {meta: true, shift: true},
            description: 'Copy',
            handler: vi.fn(),
        });
        registry.showHelp();

        const kbds = Array.from(document.querySelectorAll('kbd')).map((el) => el.textContent);
        expect(kbds).toContain('⌘ + ⇧ + C');
        registry.hideHelp();
    });

    it('should fire handler for ? key (requires shift)', async () => {
        const handler = vi.fn();
        registry.register({key: '?', description: 'test', handler});

        // Pressing ? on a keyboard sends shiftKey: true, key: '?'
        pressKey('?', {shiftKey: true});
        await flushFrames();

        expect(handler).toHaveBeenCalledOnce();
    });

    it('should NOT fire lowercase key handler when shift is held', async () => {
        const handler = vi.fn();
        registry.register({key: 'x', description: 'test', handler});

        // Shift+X sends key: 'X', shiftKey: true
        pressKey('X', {shiftKey: true});
        await flushFrames();

        expect(handler).not.toHaveBeenCalled();
    });

    it('should fire handler for explicit shift+letter binding', async () => {
        const handler = vi.fn();
        registry.register({
            key: 'x',
            description: 'test',
            handler,
            modifiers: {shift: true},
        });

        pressKey('X', {shiftKey: true});
        await flushFrames();

        expect(handler).toHaveBeenCalledOnce();
    });

    it('should not fire when typing in an input field', async () => {
        const handler = vi.fn();
        registry.register({key: 'x', description: 'test', handler});

        const input = document.createElement('input');
        document.body.appendChild(input);
        input.focus();
        input.dispatchEvent(new KeyboardEvent('keydown', {key: 'x', bubbles: true}));
        await flushFrames();

        expect(handler).not.toHaveBeenCalled();
        input.remove();
    });

    it('shows an "exo keystroke" toast with the binding description', () => {
        registry.register({key: 'x', description: 'Do the thing', handler: vi.fn()});

        pressKey('x');

        // Toast fires synchronously, before the handler is deferred. The
        // keystroke is a markdown `code` span; the description is on its own line.
        expect(Notifications.show).toHaveBeenCalledWith(
            expect.objectContaining({markdown: 'exo keystroke `x`\nDo the thing'}),
        );
    });

    it('omits the description line when none is given', () => {
        registry.register({key: 'x', description: '', handler: vi.fn()});

        pressKey('x');

        expect(Notifications.show).toHaveBeenCalledWith(
            expect.objectContaining({markdown: 'exo keystroke `x`'}),
        );
    });

    it('does not toast when no binding matches', () => {
        pressKey('z');

        expect(Notifications.show).not.toHaveBeenCalled();
    });

    describe('pass-through prefix (Ctrl+V)', () => {
        it('passes the next keystroke through instead of firing the binding', async () => {
            const handler = vi.fn();
            registry.register({key: 'c', description: 'exo C', handler});

            pressCtrl('v'); // arm
            pressKey('c'); // should reach the page, not exo
            await flushFrames();

            expect(handler).not.toHaveBeenCalled();
        });

        it('does not let a lone modifier consume the arm (e.g. Shift in "?")', async () => {
            const handler = vi.fn();
            registry.register({key: 'c', description: 'exo C', handler});

            pressCtrl('v'); // arm
            pressModifier('Shift'); // lone modifier — must NOT consume the arm
            pressKey('c'); // the real key — still passes through
            await flushFrames();

            // If Shift had consumed the arm, 'c' would have fired the binding.
            expect(handler).not.toHaveBeenCalled();
        });

        it('is one-shot: only the immediately following keystroke passes through', async () => {
            const handler = vi.fn();
            registry.register({key: 'c', description: 'exo C', handler});

            pressCtrl('v');
            pressKey('c'); // passed through
            pressKey('c'); // handled normally
            await flushFrames();

            expect(handler).toHaveBeenCalledTimes(1);
        });

        it('shows a banner toast with the TTL when arming', () => {
            pressCtrl('v');

            expect(Notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({
                    markdown: expect.stringContaining('pass'),
                    duration: 100_000,
                }),
            );
        });

        it('clears the banner toast when the key is consumed', () => {
            const dismiss = vi.fn();
            vi.mocked(Notifications.show).mockReturnValueOnce({dismiss});
            registry.register({key: 'c', description: 'exo C', handler: vi.fn()});

            pressCtrl('v'); // arm -> show returns {dismiss}
            pressKey('c'); // consume

            expect(dismiss).toHaveBeenCalled();
        });

        it('is consumed by a key typed in an input field (it already went to the page)', async () => {
            const handler = vi.fn();
            registry.register({key: 'c', description: 'exo C', handler});

            pressCtrl('v'); // arm
            const input = document.createElement('input');
            document.body.appendChild(input);
            input.dispatchEvent(new KeyboardEvent('keydown', {key: 'a', bubbles: true}));
            input.remove();
            pressKey('c'); // arm was consumed in the input — handled normally
            await flushFrames();

            expect(handler).toHaveBeenCalledOnce();
        });

        it('clears the banner toast when the arm is consumed inside an input field', () => {
            const dismiss = vi.fn();
            vi.mocked(Notifications.show).mockReturnValueOnce({dismiss});

            pressCtrl('v'); // arm -> show returns {dismiss}
            const input = document.createElement('input');
            document.body.appendChild(input);
            input.dispatchEvent(new KeyboardEvent('keydown', {key: 'a', bubbles: true}));
            input.remove();

            expect(dismiss).toHaveBeenCalled();
        });

        it('disarms when the banner toast is dismissed (e.g. TTL expiry)', async () => {
            const handler = vi.fn();
            registry.register({key: 'c', description: 'exo C', handler});

            let onDismiss: (() => void) | undefined;
            vi.mocked(Notifications.show).mockImplementationOnce((opts) => {
                onDismiss = opts.onDismiss;
                return {dismiss: vi.fn()};
            });

            pressCtrl('v'); // arm
            onDismiss?.(); // simulate the 100s TTL firing
            pressKey('c'); // should now be handled normally, not passed through
            await flushFrames();

            expect(handler).toHaveBeenCalledOnce();
        });
    });

    describe('multi-keystroke sequences', () => {
        beforeEach(() => {
            // Keep requestAnimationFrame real so flushFrames() still works;
            // only the sequence TTL runs on fake time.
            vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        function registerSequence(handler = vi.fn(), sequence = ['g', 'g']) {
            registry.register({sequence, description: 'Sequence demo', handler});
            return handler;
        }

        it('fires the handler after the full sequence', async () => {
            const handler = registerSequence();

            pressKey('g');
            expect(handler).not.toHaveBeenCalled();
            pressKey('g');
            await flushFrames();

            expect(handler).toHaveBeenCalledOnce();
        });

        it('swallows the prefix keystroke (preventDefault)', () => {
            registerSequence();

            const event = new KeyboardEvent('keydown', {key: 'g', bubbles: true, cancelable: true});
            document.dispatchEvent(event);

            expect(event.defaultPrevented).toBe(true);
        });

        it('does not swallow a key that is neither a binding nor a prefix', () => {
            registerSequence();

            const event = new KeyboardEvent('keydown', {key: 'z', bubbles: true, cancelable: true});
            document.dispatchEvent(event);

            expect(event.defaultPrevented).toBe(false);
            expect(Notifications.show).not.toHaveBeenCalled();
        });

        it('shows a pending banner naming the prefix, on the sequence TTL', () => {
            registerSequence();

            pressKey('g');

            expect(Notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({
                    markdown: expect.stringContaining('`g`'),
                    duration: SEQUENCE_TTL_MS,
                }),
            );
        });

        it('dismisses the pending banner when the sequence completes', () => {
            const dismiss = vi.fn();
            vi.mocked(Notifications.show).mockReturnValueOnce({dismiss} as never);
            registerSequence();

            pressKey('g');
            pressKey('g');

            expect(dismiss).toHaveBeenCalled();
        });

        it('announces the completed sequence as a single chip', () => {
            registerSequence();

            pressKey('g');
            pressKey('g');

            expect(Notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({markdown: 'exo keystroke `gg`\nSequence demo'}),
            );
        });

        it('resets after the TTL, so a late second key does not fire', async () => {
            const handler = registerSequence();

            pressKey('g');
            vi.advanceTimersByTime(SEQUENCE_TTL_MS + 1);
            pressKey('g'); // starts a fresh pending sequence instead
            await flushFrames();

            expect(handler).not.toHaveBeenCalled();
            // Two pending banners were shown, one per prefix press.
            const pendingCalls = vi
                .mocked(Notifications.show)
                .mock.calls.filter(([opts]) => String(opts.markdown).includes('pending'));
            expect(pendingCalls).toHaveLength(2);
        });

        it('restarts the TTL on every step of a longer sequence', async () => {
            const handler = vi.fn();
            registry.register({sequence: ['g', 'i', 'g'], description: 'three', handler});

            pressKey('g');
            vi.advanceTimersByTime(SEQUENCE_TTL_MS - 100);
            pressKey('i');
            vi.advanceTimersByTime(SEQUENCE_TTL_MS - 100);
            pressKey('g');
            await flushFrames();

            expect(handler).toHaveBeenCalledOnce();
        });

        it('aborts when the pending banner is dismissed (click)', async () => {
            const handler = registerSequence();
            let onDismiss: (() => void) | undefined;
            vi.mocked(Notifications.show).mockImplementationOnce((opts) => {
                onDismiss = opts.onDismiss;
                return {dismiss: vi.fn()} as never;
            });

            pressKey('g');
            onDismiss?.();
            pressKey('g');
            await flushFrames();

            expect(handler).not.toHaveBeenCalled();
        });

        it('processes the aborting key normally when a prefix is abandoned', async () => {
            const sequenceHandler = registerSequence();
            const singleHandler = vi.fn();
            registry.register({key: 'f', description: 'single f', handler: singleHandler});

            pressKey('g');
            pressKey('f');
            await flushFrames();

            expect(sequenceHandler).not.toHaveBeenCalled();
            expect(singleHandler).toHaveBeenCalledOnce();
            expect(Notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({markdown: 'exo keystroke `f`\nsingle f'}),
            );
        });

        it('ignores a lone modifier mid-sequence', async () => {
            const handler = registerSequence();

            pressKey('g');
            pressModifier('Shift');
            pressKey('g');
            await flushFrames();

            expect(handler).toHaveBeenCalledOnce();
        });

        it('matches a shifted step only on a real shifted keydown', async () => {
            const shifted = vi.fn();
            registry.register({sequence: ['g', 'shift+g'], description: 'gG', handler: shifted});
            const plain = registerSequence();

            pressKey('g');
            pressKey('G', {shiftKey: true});
            await flushFrames();

            expect(shifted).toHaveBeenCalledOnce();
            expect(plain).not.toHaveBeenCalled();
        });

        it('leaves single bindings untouched by a registered sequence', async () => {
            registerSequence();
            const handler = vi.fn();
            registry.register({key: 'x', description: 'single', handler});

            pressKey('x');
            await flushFrames();

            expect(handler).toHaveBeenCalledOnce();
            expect(Notifications.show).not.toHaveBeenCalledWith(
                expect.objectContaining({markdown: expect.stringContaining('pending')}),
            );
        });

        it('lets a single binding shadow a sequence with the same first key', async () => {
            const sequenceHandler = registerSequence();
            const singleHandler = vi.fn();
            registry.register({key: 'g', description: 'single g', handler: singleHandler});

            pressKey('g');
            await flushFrames();

            expect(singleHandler).toHaveBeenCalledOnce();
            expect(sequenceHandler).not.toHaveBeenCalled();
        });

        it('cancels a pending sequence when typing goes to an input field', async () => {
            const handler = registerSequence();

            pressKey('g');
            const input = document.createElement('input');
            document.body.appendChild(input);
            input.dispatchEvent(new KeyboardEvent('keydown', {key: 'a', bubbles: true}));
            input.remove();
            pressKey('g');
            await flushFrames();

            expect(handler).not.toHaveBeenCalled();
        });

        it('cancels a pending sequence when pass-through arms', async () => {
            const handler = registerSequence();

            pressKey('g'); // pending
            pressCtrl('v'); // arm pass-through — cancels the sequence
            pressKey('g'); // passed through to the page
            pressKey('g'); // fresh prefix, not a completion
            await flushFrames();

            expect(handler).not.toHaveBeenCalled();
        });

        it('never starts a sequence from a passed-through key', () => {
            registerSequence();

            pressCtrl('v');
            const event = new KeyboardEvent('keydown', {key: 'g', bubbles: true, cancelable: true});
            document.dispatchEvent(event);

            expect(event.defaultPrevented).toBe(false);
            expect(Notifications.show).not.toHaveBeenCalledWith(
                expect.objectContaining({markdown: expect.stringContaining('pending')}),
            );
        });

        it('clears pending state on unlisten', () => {
            const dismiss = vi.fn();
            vi.mocked(Notifications.show).mockReturnValueOnce({dismiss} as never);
            registerSequence();

            pressKey('g');
            registry.unlisten();

            expect(dismiss).toHaveBeenCalled();
            expect(() => vi.advanceTimersByTime(SEQUENCE_TTL_MS + 1)).not.toThrow();
        });

        it('clear() removes sequences and resets pending state', async () => {
            const handler = registerSequence();

            pressKey('g');
            registry.clear();
            pressKey('g');
            pressKey('g');
            await flushFrames();

            expect(handler).not.toHaveBeenCalled();
        });

        it('lists a sequence as its concatenated keys in the help overlay', () => {
            registerSequence();
            registry.showHelp();

            const kbds = Array.from(document.querySelectorAll('kbd')).map((el) => el.textContent);
            expect(kbds).toContain('gg');
            registry.hideHelp();
        });

        it('unregisterSequence removes the sequence and its prefix', () => {
            registerSequence();
            registry.unregisterSequence(['g', 'g']);

            const event = new KeyboardEvent('keydown', {key: 'g', bubbles: true, cancelable: true});
            document.dispatchEvent(event);

            expect(event.defaultPrevented).toBe(false);
        });

        it('rejects Escape as a sequence step and bindings with neither key nor sequence', () => {
            const error = vi.spyOn(console, 'error').mockImplementation(() => {});
            const handler = vi.fn();

            registry.register({sequence: ['g', 'Escape'], description: 'bad', handler});
            registry.register({description: 'worse', handler});

            expect(error).toHaveBeenCalledTimes(2);
            pressKey('g');
            expect(Notifications.show).not.toHaveBeenCalled();
            error.mockRestore();
        });
    });

    it('should show help overlay on ?', async () => {
        // ? help is auto-registered in constructor
        pressKey('?', {shiftKey: true});
        await flushFrames();

        const overlay = document.querySelector('[style*="position: fixed"]');
        expect(overlay).not.toBeNull();

        // Clean up
        registry.hideHelp();
    });
});

describe('when guards, silent bindings, and interactive help', () => {
    let registry: KeybindingRegistry;
    const notifier = {show: vi.fn()};

    beforeEach(() => {
        vi.clearAllMocks();
        registry = new KeybindingRegistry();
        registry.setNotifier(notifier);
        registry.listen();
    });

    afterEach(() => {
        registry.hideHelp();
        registry.unlisten();
    });

    function press(key: string, init: KeyboardEventInit = {}): boolean {
        const event = new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true, ...init});
        document.dispatchEvent(event);
        return event.defaultPrevented;
    }

    function findHelpRow(description: string): HTMLElement {
        // A row is the innermost div holding the description and a <kbd> chip.
        const row = Array.from(document.querySelectorAll('div')).find(
            (el) =>
                Array.from(el.children).some((child) => child.tagName === 'KBD') &&
                el.textContent?.includes(description),
        );
        expect(row).toBeDefined();
        return row as HTMLElement;
    }

    it('matches meta+shift+letter bindings (Cmd+Shift+C style)', async () => {
        const handler = vi.fn();
        registry.register({
            key: 'c',
            modifiers: {meta: true, shift: true},
            description: 'copy',
            handler,
        });

        press('C', {metaKey: true, shiftKey: true});
        await flushFrames();

        expect(handler).toHaveBeenCalledOnce();
    });

    it('a when-guarded binding lets the key fall through while inactive', async () => {
        const handler = vi.fn();
        registry.register({key: 'j', description: 'guarded', handler, when: () => false});

        const prevented = press('j');
        await flushFrames();

        expect(handler).not.toHaveBeenCalled();
        expect(prevented).toBe(false);
    });

    it('a when-guarded binding fires while its guard holds', async () => {
        const handler = vi.fn();
        registry.register({key: 'j', description: 'guarded', handler, when: () => true});

        const prevented = press('j');
        await flushFrames();

        expect(handler).toHaveBeenCalledOnce();
        expect(prevented).toBe(true);
    });

    it('a silent binding fires without announcing', async () => {
        const handler = vi.fn();
        registry.register({key: 'j', description: 'quiet', handler, silent: true});

        press('j');
        await flushFrames();

        expect(handler).toHaveBeenCalledOnce();
        expect(notifier.show).not.toHaveBeenCalled();
    });

    it('q closes the help overlay, and stays free otherwise', async () => {
        registry.showHelp();
        expect(document.body.textContent).toContain('Keyboard Shortcuts');

        press('q');
        await flushFrames();
        expect(document.body.textContent).not.toContain('Keyboard Shortcuts');

        // Overlay closed: q is not intercepted any more.
        expect(press('q')).toBe(false);
    });

    it('clear() keeps both built-in help bindings', () => {
        registry.register({key: 'z', description: 'custom', handler: vi.fn()});

        registry.clear();

        const keys = registry.getAll().map((kb) => kb.key);
        expect(keys).toContain('?');
        expect(keys).toContain('q');
        expect(keys).not.toContain('z');
    });

    it('clear() restores the real builtins even after a page overrode them', () => {
        registry.register({key: 'q', description: 'usurper', handler: vi.fn()});

        registry.clear();

        const q = registry.getAll().find((kb) => kb.key === 'q');
        expect(q?.description).toBe('Close the help overlay');
    });

    it('the pending window rides the banner: no hidden timer expires it', async () => {
        vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
        const handler = vi.fn();
        registry.register({sequence: ['g', 'g'], description: 'chord', handler});
        // The banner is alive (e.g. hovered, countdown paused) and never
        // auto-dismisses — the sequence window must stay open with it.
        notifier.show.mockReturnValueOnce({dismiss: vi.fn()});

        press('g');
        vi.advanceTimersByTime(10 * SEQUENCE_TTL_MS);
        press('g');
        vi.useRealTimers();
        await flushFrames();

        expect(handler).toHaveBeenCalledOnce();
    });

    it('silent mode still expires the pending window via the fallback timer', async () => {
        vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
        registry.setNotifier(null);
        const handler = vi.fn();
        registry.register({sequence: ['g', 'g'], description: 'chord', handler});

        press('g');
        vi.advanceTimersByTime(SEQUENCE_TTL_MS + 1);
        press('g');
        vi.useRealTimers();
        await flushFrames();

        expect(handler).not.toHaveBeenCalled();
    });

    it('silent mode still disarms pass-through via the fallback timer', () => {
        vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
        registry.setNotifier(null);

        // Arm pass-through (ctrl+v), then let the TTL lapse un-consumed.
        press('v', {ctrlKey: true});
        vi.advanceTimersByTime(100_000 + 1);

        // Disarmed: a bound key is intercepted again instead of passed through.
        const handler = vi.fn();
        registry.register({key: 'j', description: 'bound', handler});
        const prevented = press('j');
        vi.useRealTimers();

        expect(prevented).toBe(true);
    });

    it('an inactive guarded row shows no hover affordance', () => {
        const handler = vi.fn();
        registry.register({key: 'z', description: 'Zap the page', handler, when: () => false});
        registry.showHelp();
        const row = findHelpRow('Zap the page');

        row.dispatchEvent(new Event('mouseenter'));

        expect(row.style.cursor).toBe('default');
        expect(row.style.background).toBe('transparent');
    });

    it('an active row shows the pointer cursor and highlight on hover', () => {
        registry.register({key: 'z', description: 'Zap the page', handler: vi.fn()});
        registry.showHelp();
        const row = findHelpRow('Zap the page');

        row.dispatchEvent(new Event('mouseenter'));

        expect(row.style.cursor).toBe('pointer');
        expect(row.style.background).not.toBe('transparent');
    });

    it('an inactive guarded sequence does not swallow its prefix key', async () => {
        const handler = vi.fn();
        registry.register({
            sequence: ['g', 'g'],
            description: 'guarded sequence',
            handler,
            when: () => false,
        });

        const prevented = press('g');
        press('g');
        await flushFrames();

        expect(prevented).toBe(false);
        expect(handler).not.toHaveBeenCalled();
    });

    it('rejects ctrl+v as a sequence step (reserved for pass-through)', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        registry.register({sequence: ['ctrl+v', 'g'], description: 'bad', handler: vi.fn()});

        expect(error).toHaveBeenCalledOnce();
        error.mockRestore();
    });

    it('clicking a help row whose guard is false does nothing', async () => {
        const handler = vi.fn();
        registry.register({key: 'z', description: 'Zap the page', handler, when: () => false});
        registry.showHelp();

        findHelpRow('Zap the page').dispatchEvent(new MouseEvent('click', {bubbles: true}));
        await flushFrames();

        expect(handler).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('Keyboard Shortcuts');
    });

    it('clicking a help row invokes its binding and closes the overlay', async () => {
        const handler = vi.fn();
        registry.register({key: 'z', description: 'Zap the page', handler});
        registry.showHelp();

        findHelpRow('Zap the page').dispatchEvent(new MouseEvent('click', {bubbles: true}));
        await flushFrames();

        expect(handler).toHaveBeenCalledOnce();
        expect(document.body.textContent).not.toContain('Keyboard Shortcuts');
    });

    describe('help groups', () => {
        const registerViews = (handlers: Array<() => void>, when?: () => boolean) =>
            handlers.forEach((handler, i) =>
                registry.register({
                    sequence: ['g', String(i + 1)],
                    description: `Show view ${i + 1}`,
                    helpGroup: 'Show view N',
                    handler,
                    when,
                    context: 'Panel',
                }),
            );
        const header = () => document.querySelector<HTMLElement>('.exo-help-group')!;
        const visibleRowTexts = () =>
            Array.from(document.querySelectorAll<HTMLElement>('.exo-help-row'))
                .filter((row) => (row.parentElement as HTMLElement).style.display !== 'none')
                .map((row) => row.textContent ?? '');
        const click = (element: HTMLElement) =>
            element.dispatchEvent(new MouseEvent('click', {bubbles: true}));

        it('collapse into one row naming the group and its first … last keys', () => {
            registry.register({key: 'z', description: 'Zap', handler: vi.fn(), context: 'Panel'});
            registerViews([vi.fn(), vi.fn(), vi.fn()]);
            registry.showHelp();

            expect(document.querySelectorAll('.exo-help-group')).toHaveLength(1);
            expect(header().textContent).toContain('▸ Show view N');
            expect(header().querySelector('kbd')?.textContent).toMatch(/^g.*1 … g.*3$/);
            expect(header().getAttribute('aria-expanded')).toBe('false');
            expect(visibleRowTexts().some((text) => text.includes('Show view 1'))).toBe(false);
            expect(visibleRowTexts().some((text) => text.includes('Zap'))).toBe(true);
        });

        it('a click expands the group in place, a second click collapses it', async () => {
            registerViews([vi.fn(), vi.fn(), vi.fn()]);
            registry.showHelp();

            click(header());
            await flushFrames();
            expect(document.body.textContent).toContain('Keyboard Shortcuts');
            expect(header().getAttribute('aria-expanded')).toBe('true');
            expect(header().textContent).toContain('▾ Show view N');
            const expanded = visibleRowTexts();
            for (const n of [1, 2, 3]) {
                expect(expanded.some((text) => text.includes(`Show view ${n}`))).toBe(true);
            }

            click(header());
            expect(header().getAttribute('aria-expanded')).toBe('false');
            expect(visibleRowTexts().some((text) => text.includes('Show view'))).toBe(false);
        });

        it('an expanded member row invokes its binding and closes the overlay', async () => {
            const handlers = [vi.fn(), vi.fn(), vi.fn()];
            registerViews(handlers);
            registry.showHelp();
            click(header());

            click(findHelpRow('Show view 2'));
            await flushFrames();

            expect(handlers[1]).toHaveBeenCalledOnce();
            expect(handlers[0]).not.toHaveBeenCalled();
            expect(document.body.textContent).not.toContain('Keyboard Shortcuts');
        });

        it('expands while every member is guarded off; the members stay inert', async () => {
            const handlers = [vi.fn(), vi.fn()];
            registerViews(handlers, () => false);
            registry.showHelp();

            header().dispatchEvent(new Event('mouseenter'));
            expect(header().style.cursor).toBe('pointer');
            click(header());
            expect(header().getAttribute('aria-expanded')).toBe('true');

            click(findHelpRow('Show view 1'));
            await flushFrames();
            expect(handlers[0]).not.toHaveBeenCalled();
            expect(document.body.textContent).toContain('Keyboard Shortcuts');
        });
    });

    describe('help filter', () => {
        const registerViews = (handlers: Array<() => void>) =>
            handlers.forEach((handler, i) =>
                registry.register({
                    sequence: ['g', String(i + 1)],
                    description: `Show view ${i + 1}`,
                    helpGroup: 'Show view N',
                    handler,
                    context: 'Panel',
                }),
            );
        const filterInput = () => document.querySelector<HTMLInputElement>('#exo-help-filter')!;
        const typeQuery = (value: string) => {
            const input = filterInput();
            input.value = value;
            input.dispatchEvent(new Event('input', {bubbles: true}));
        };
        const isRowVisible = (row: HTMLElement): boolean => {
            let node: HTMLElement | null = row;
            while (node) {
                if (node.style.display === 'none') return false;
                if (node.id === 'exo-help-groups') return true;
                node = node.parentElement;
            }
            return true;
        };
        const visibleDescriptions = () =>
            Array.from(document.querySelectorAll<HTMLElement>('.exo-help-row'))
                .filter(isRowVisible)
                .map((row) => row.textContent ?? '');
        const groupHeader = () => document.querySelector<HTMLElement>('.exo-help-group')!;
        const groupMembers = () => groupHeader().nextElementSibling as HTMLElement;

        it('opens with the filter focused and shows every row on an empty query', () => {
            registry.register({key: 'z', description: 'Zap the page', handler: vi.fn()});
            registry.register({key: 'x', description: 'Xylophone', handler: vi.fn()});

            registry.showHelp();

            expect(document.activeElement).toBe(filterInput());
            expect(filterInput().value).toBe('');
            const visible = visibleDescriptions();
            expect(visible.some((text) => text.includes('Zap the page'))).toBe(true);
            expect(visible.some((text) => text.includes('Xylophone'))).toBe(true);
        });

        it('filters case-insensitively by subsequence over description, key and context', () => {
            registry.register({
                key: 'z',
                description: 'Zap the page',
                handler: vi.fn(),
                context: 'Panel',
            });
            registry.register({
                key: 'x',
                description: 'Xylophone',
                handler: vi.fn(),
                context: 'Other',
            });
            registry.showHelp();

            typeQuery('ZPG');
            expect(visibleDescriptions().some((text) => text.includes('Zap the page'))).toBe(true);
            expect(visibleDescriptions().some((text) => text.includes('Xylophone'))).toBe(false);

            typeQuery('x');
            expect(visibleDescriptions().some((text) => text.includes('Xylophone'))).toBe(true);
            expect(visibleDescriptions().some((text) => text.includes('Zap the page'))).toBe(false);

            typeQuery('panel');
            expect(visibleDescriptions().some((text) => text.includes('Zap the page'))).toBe(true);
            expect(visibleDescriptions().some((text) => text.includes('Xylophone'))).toBe(false);
        });

        it('hides a context whose rows all fall away', () => {
            registry.register({
                key: 'z',
                description: 'Zap the page',
                handler: vi.fn(),
                context: 'Panel',
            });
            registry.register({
                key: 'x',
                description: 'Xylophone',
                handler: vi.fn(),
                context: 'Other',
            });
            registry.showHelp();

            typeQuery('zap');

            const headers = Array.from(
                document.querySelectorAll<HTMLElement>('#exo-help-groups h3'),
            );
            const headerFor = (name: string) => headers.find((h) => h.textContent === name)!;
            expect(headerFor('Panel').parentElement!.style.display).not.toBe('none');
            expect(headerFor('Other').parentElement!.style.display).toBe('none');
        });

        it('reveals a matching helpGroup expanded with only its matching members', () => {
            registerViews([vi.fn(), vi.fn(), vi.fn()]);
            registry.showHelp();

            typeQuery('show view 2');

            expect(groupHeader().getAttribute('aria-expanded')).toBe('true');
            expect(groupHeader().textContent).toContain('▾ Show view N');
            expect(groupMembers().style.display).toBe('block');
            const visible = visibleDescriptions();
            expect(visible.some((text) => text.includes('Show view 2'))).toBe(true);
            expect(visible.some((text) => text.includes('Show view 1'))).toBe(false);
            expect(visible.some((text) => text.includes('Show view 3'))).toBe(false);
        });

        it('typing into the filter does not fire registry or page bindings', async () => {
            const handler = vi.fn();
            registry.register({key: 'a', description: 'Alpha', handler});
            registry.showHelp();
            const input = filterInput();
            input.focus();

            const keystrokes: KeyboardEventInit[] = [
                {key: 'a'},
                {key: 'q'},
                {key: '?', shiftKey: true},
            ];
            for (const init of keystrokes) {
                input.dispatchEvent(new KeyboardEvent('keydown', {...init, bubbles: true}));
            }
            await flushFrames();

            expect(handler).not.toHaveBeenCalled();
            expect(document.body.textContent).toContain('Keyboard Shortcuts');
        });

        it('Escape closes the overlay from the filter', () => {
            registry.showHelp();

            filterInput().dispatchEvent(
                new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}),
            );

            expect(document.body.textContent).not.toContain('Keyboard Shortcuts');
        });

        it('Enter runs the first visible matching row and closes', async () => {
            const zap = vi.fn();
            const xylophone = vi.fn();
            registry.register({
                key: 'z',
                description: 'Zap the page',
                handler: zap,
                context: 'Panel',
            });
            registry.register({
                key: 'x',
                description: 'Xylophone',
                handler: xylophone,
                context: 'Other',
            });
            registry.showHelp();
            typeQuery('zap');

            filterInput().dispatchEvent(
                new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}),
            );
            await flushFrames();

            expect(zap).toHaveBeenCalledOnce();
            expect(xylophone).not.toHaveBeenCalled();
            expect(document.body.textContent).not.toContain('Keyboard Shortcuts');
        });

        it('re-runs the column fit after a filter change', () => {
            registry.register({key: 'z', description: 'Zap the page', handler: vi.fn()});
            registry.showHelp();
            const groupsEl = document.querySelector<HTMLElement>('#exo-help-groups')!;
            groupsEl.style.columnCount = '';

            typeQuery('zap');

            expect(groupsEl.style.columnCount).toBe('1');
        });

        it('an empty query restores every row and collapses groups again', () => {
            registerViews([vi.fn(), vi.fn()]);
            registry.register({key: 'z', description: 'Zap', handler: vi.fn(), context: 'Panel'});
            registry.showHelp();

            typeQuery('show view 1');
            expect(groupHeader().getAttribute('aria-expanded')).toBe('true');

            typeQuery('');
            expect(groupHeader().getAttribute('aria-expanded')).toBe('false');
            expect(groupHeader().textContent).toContain('▸ Show view N');
            expect(groupMembers().style.display).toBe('none');
            expect(visibleDescriptions().some((text) => text.includes('Zap'))).toBe(true);
        });

        it('matches modifier words and aliases (shift, cmd/command, option, ctrl, hyper, tab)', () => {
            registry.register({
                key: 'G',
                modifiers: {shift: true},
                description: 'Jump',
                handler: vi.fn(),
                context: 'Panel',
            });
            registry.register({
                key: 'C',
                modifiers: {meta: true, shift: true},
                description: 'Copy',
                handler: vi.fn(),
                context: 'Panel',
            });
            registry.register({
                key: 'z',
                modifiers: {alt: true},
                description: 'Zap',
                handler: vi.fn(),
                context: 'Panel',
            });
            registry.register({
                key: 'k',
                modifiers: {ctrl: true},
                description: 'Kill',
                handler: vi.fn(),
                context: 'Panel',
            });
            registry.register({
                key: 'H',
                modifiers: {ctrl: true, alt: true, meta: true, shift: true},
                description: 'Hype',
                handler: vi.fn(),
                context: 'Panel',
            });
            registry.register({
                key: 'Tab',
                description: 'Move focus',
                handler: vi.fn(),
                context: 'Panel',
            });
            registry.showHelp();

            typeQuery('shift g');
            expect(visibleDescriptions().some((text) => text.includes('Jump'))).toBe(true);

            typeQuery('command shift c');
            expect(visibleDescriptions().some((text) => text.includes('Copy'))).toBe(true);
            expect(visibleDescriptions().some((text) => text.includes('Jump'))).toBe(false);

            typeQuery('option');
            expect(visibleDescriptions().some((text) => text.includes('Zap'))).toBe(true);

            typeQuery('control');
            expect(visibleDescriptions().some((text) => text.includes('Kill'))).toBe(true);

            typeQuery('hyper');
            expect(visibleDescriptions().some((text) => text.includes('Hype'))).toBe(true);
            expect(visibleDescriptions().some((text) => text.includes('Jump'))).toBe(false);

            typeQuery('tab');
            expect(visibleDescriptions().some((text) => text.includes('Move focus'))).toBe(true);

            // The glyphs stay as they were; only the searchable words changed.
            expect(findHelpRow('Jump').querySelector('kbd')?.textContent).toBe('⇧ + G');
        });

        it('matches tokens in any order, so context + modifier + key finds one row', () => {
            registry.register({
                key: 'G',
                modifiers: {shift: true},
                description: 'Jump to last pipeline',
                handler: vi.fn(),
                context: 'Spinnaker',
            });
            registry.register({
                key: 'e',
                description: 'Toggle execution details',
                handler: vi.fn(),
                context: 'Spinnaker',
            });
            registry.register({
                key: 'x',
                description: 'Xylophone',
                handler: vi.fn(),
                context: 'Other',
            });
            registry.showHelp();

            typeQuery('spinnaker');
            expect(visibleDescriptions().some((t) => t.includes('Jump to last pipeline'))).toBe(
                true,
            );
            expect(visibleDescriptions().some((t) => t.includes('Toggle execution details'))).toBe(
                true,
            );
            expect(visibleDescriptions().some((t) => t.includes('Xylophone'))).toBe(false);

            typeQuery('spinnaker shift g');
            expect(visibleDescriptions().some((t) => t.includes('Jump to last pipeline'))).toBe(
                true,
            );
            expect(visibleDescriptions().some((t) => t.includes('Toggle execution details'))).toBe(
                false,
            );

            typeQuery('g shift spinnaker');
            expect(visibleDescriptions().some((t) => t.includes('Jump to last pipeline'))).toBe(
                true,
            );
        });

        it('matches a quoted term against the displayed key, case-sensitively', () => {
            registry.register({
                key: 'g',
                description: 'Lower g',
                handler: vi.fn(),
                context: 'Panel',
            });
            registry.register({
                key: 'G',
                modifiers: {shift: true},
                description: 'Upper G',
                handler: vi.fn(),
                context: 'Panel',
            });
            registry.register({
                sequence: ['g', 'g'],
                description: 'Chord',
                handler: vi.fn(),
                context: 'Panel',
            });
            registry.showHelp();

            // Unquoted: case-insensitive, matches both g and ⇧ + G.
            typeQuery('g');
            expect(visibleDescriptions().some((t) => t.includes('Lower g'))).toBe(true);
            expect(visibleDescriptions().some((t) => t.includes('Upper G'))).toBe(true);

            // Quoted: exact case on the displayed key — only ⇧ + G.
            typeQuery('"G"');
            expect(visibleDescriptions().some((t) => t.includes('Upper G'))).toBe(true);
            expect(visibleDescriptions().some((t) => t.includes('Lower g'))).toBe(false);

            // A quoted full key matches the same row; a quoted sequence of the
            // wrong case does not.
            typeQuery('"⇧ + G"');
            expect(visibleDescriptions().some((t) => t.includes('Upper G'))).toBe(true);
            typeQuery('"GG"');
            expect(visibleDescriptions().some((t) => t.includes('Chord'))).toBe(false);
        });

        it('combines quoted and unquoted tokens and filters live on an open quote', () => {
            registry.register({
                key: 'G',
                modifiers: {shift: true},
                description: 'Jump',
                handler: vi.fn(),
                context: 'Spinnaker',
            });
            registry.register({
                key: 'g',
                description: 'Lower g',
                handler: vi.fn(),
                context: 'Spinnaker',
            });
            registry.register({
                key: 'x',
                description: 'Other',
                handler: vi.fn(),
                context: 'Other',
            });
            registry.showHelp();

            // Quoted + unquoted tokens combine (any order).
            typeQuery('spinnaker "G"');
            expect(visibleDescriptions().some((t) => t.includes('Jump'))).toBe(true);
            expect(visibleDescriptions().some((t) => t.includes('Lower g'))).toBe(false);
            expect(visibleDescriptions().some((t) => t.includes('Other'))).toBe(false);

            // An unterminated quote filters live as if closed.
            typeQuery('"G');
            expect(visibleDescriptions().some((t) => t.includes('Jump'))).toBe(true);
            expect(visibleDescriptions().some((t) => t.includes('Lower g'))).toBe(false);

            // An empty quoted term adds no constraint.
            typeQuery('""');
            expect(visibleDescriptions().some((t) => t.includes('Jump'))).toBe(true);
            expect(visibleDescriptions().some((t) => t.includes('Other'))).toBe(true);
        });
    });

    describe('help keyboard navigation', () => {
        const registerViews = (handlers: Array<() => void>) =>
            handlers.forEach((handler, i) =>
                registry.register({
                    sequence: ['g', String(i + 1)],
                    description: `Show view ${i + 1}`,
                    helpGroup: 'Show view N',
                    handler,
                    context: 'Panel',
                }),
            );
        const filterInput = () => document.querySelector<HTMLInputElement>('#exo-help-filter')!;
        const selectedRow = () => document.querySelector<HTMLElement>('.exo-help-selected');
        const typeQuery = (value: string) => {
            const input = filterInput();
            input.value = value;
            input.dispatchEvent(new Event('input', {bubbles: true}));
        };
        const pressInFilter = (key: string, init: KeyboardEventInit = {}) => {
            filterInput().dispatchEvent(
                new KeyboardEvent('keydown', {key, bubbles: true, ...init}),
            );
        };
        const isShownRow = (row: HTMLElement): boolean => {
            let node: HTMLElement | null = row;
            while (node) {
                if (node.style.display === 'none') return false;
                if (node.id === 'exo-help-groups') return true;
                node = node.parentElement;
            }
            return true;
        };
        const visibleRows = () =>
            Array.from(document.querySelectorAll<HTMLElement>('.exo-help-row')).filter(isShownRow);

        it('selects the first visible active row on open and keeps focus in the filter', () => {
            registry.register({key: 'a', description: 'Alpha', handler: vi.fn(), context: 'Panel'});

            registry.showHelp();

            expect(document.activeElement).toBe(filterInput());
            expect(selectedRow()).toBe(visibleRows()[0]);
        });

        it('Tab / ArrowDown move forward, Shift+Tab / ArrowUp back, wrapping at the ends', () => {
            registry.register({key: 'a', description: 'Alpha', handler: vi.fn(), context: 'Panel'});
            registry.register({key: 'b', description: 'Beta', handler: vi.fn(), context: 'Panel'});
            registry.showHelp();
            const rows = visibleRows();

            pressInFilter('Tab');
            expect(selectedRow()).toBe(rows[1]);
            pressInFilter('ArrowDown');
            expect(selectedRow()).toBe(rows[2]);
            pressInFilter('Tab', {shiftKey: true});
            expect(selectedRow()).toBe(rows[1]);
            pressInFilter('ArrowUp');
            expect(selectedRow()).toBe(rows[0]);
            pressInFilter('ArrowUp');
            expect(selectedRow()).toBe(rows[rows.length - 1]);
        });

        it('skips rows the filter hides and rows whose guard is false', () => {
            registry.register({key: 'a', description: 'Alpha', handler: vi.fn(), context: 'Panel'});
            registry.register({
                key: 'b',
                description: 'Beta',
                handler: vi.fn(),
                when: () => false,
                context: 'Panel',
            });
            registry.register({key: 'c', description: 'Gamma', handler: vi.fn(), context: 'Panel'});
            registry.showHelp();
            typeQuery('panel');

            expect(selectedRow()?.textContent).toContain('Alpha');
            pressInFilter('Tab');
            expect(selectedRow()?.textContent).toContain('Gamma');
        });

        it('keeps focus in the filter while navigating', () => {
            registry.register({key: 'a', description: 'Alpha', handler: vi.fn()});
            registry.showHelp();

            pressInFilter('Tab');

            expect(document.activeElement).toBe(filterInput());
        });

        it('Enter runs the selected row and closes the overlay', async () => {
            const alpha = vi.fn();
            const beta = vi.fn();
            registry.register({key: 'a', description: 'Alpha', handler: alpha, context: 'Panel'});
            registry.register({key: 'b', description: 'Beta', handler: beta, context: 'Panel'});
            registry.showHelp();
            typeQuery('panel');
            pressInFilter('Tab');

            pressInFilter('Enter');
            await flushFrames();

            expect(beta).toHaveBeenCalledOnce();
            expect(alpha).not.toHaveBeenCalled();
            expect(document.body.textContent).not.toContain('Keyboard Shortcuts');
        });

        it('typing resets the selection to the first match, so Enter runs it', async () => {
            const alpha = vi.fn();
            const beta = vi.fn();
            registry.register({key: 'a', description: 'Alpha', handler: alpha, context: 'Panel'});
            registry.register({key: 'b', description: 'Beta', handler: beta, context: 'Panel'});
            registry.showHelp();
            pressInFilter('Tab');

            typeQuery('beta');
            expect(selectedRow()?.textContent).toContain('Beta');

            pressInFilter('Enter');
            await flushFrames();

            expect(beta).toHaveBeenCalledOnce();
            expect(alpha).not.toHaveBeenCalled();
        });

        it('Tab into a collapsed helpGroup expands it and reaches its members', () => {
            registerViews([vi.fn(), vi.fn()]);
            registry.register({key: 'z', description: 'Zap', handler: vi.fn(), context: 'Panel'});
            registry.showHelp();
            const header = document.querySelector<HTMLElement>('.exo-help-group')!;
            const members = header.nextElementSibling as HTMLElement;
            expect(header.getAttribute('aria-expanded')).toBe('false');

            pressInFilter('Tab');
            pressInFilter('Tab');

            expect(header.getAttribute('aria-expanded')).toBe('true');
            expect(members.style.display).toBe('block');
            expect(selectedRow()?.textContent).toContain('Show view 1');
        });

        it('leaves no selection when nothing matches, and Tab/Enter are inert', async () => {
            registry.register({key: 'a', description: 'Alpha', handler: vi.fn(), context: 'Panel'});
            registry.showHelp();

            typeQuery('zzzznomatch');

            expect(selectedRow()).toBeNull();
            pressInFilter('Tab');
            expect(selectedRow()).toBeNull();
            pressInFilter('Enter');
            await flushFrames();
            expect(document.body.textContent).toContain('Keyboard Shortcuts');
        });

        it('the selection highlight survives mouseleave', () => {
            registry.register({key: 'a', description: 'Alpha', handler: vi.fn()});
            registry.showHelp();
            const row = selectedRow()!;

            row.dispatchEvent(new Event('mouseenter'));
            row.dispatchEvent(new Event('mouseleave'));

            expect(row.classList.contains('exo-help-selected')).toBe(true);
            expect(row.style.background).not.toBe('transparent');
            expect(row.style.background).not.toBe('');
        });
    });

    it('hovering a help row highlights it', () => {
        registry.register({key: 'z', description: 'Zap the page', handler: vi.fn()});
        registry.showHelp();
        const row = findHelpRow('Zap the page');

        row.dispatchEvent(new Event('mouseenter'));
        expect(row.style.background).not.toBe('transparent');
        expect(row.style.background).not.toBe('');

        row.dispatchEvent(new Event('mouseleave'));
        expect(row.style.background).toBe('transparent');
    });
});

describe('banner tags', () => {
    let registry: KeybindingRegistry;
    const notifier = {show: vi.fn()};

    beforeEach(() => {
        vi.clearAllMocks();
        registry = new KeybindingRegistry();
        registry.setNotifier(notifier);
        registry.listen();
    });

    afterEach(() => {
        registry.unlisten();
    });

    const press = (key: string, init: KeyboardEventInit = {}) =>
        document.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, ...init}));

    it('tags a fired binding keystroke.fired plus its context as a slug', () => {
        registry.register({
            key: 'v',
            description: 'Toggle Viewed',
            context: 'GitHub PR review',
            handler: vi.fn(),
        });
        press('v');
        expect(notifier.show).toHaveBeenCalledWith(
            expect.objectContaining({tag: 'keystroke.fired.github-pr-review'}),
        );
    });

    it('tags a binding without a context keystroke.fired', () => {
        registry.register({key: 'x', description: 'Do the thing', handler: vi.fn()});
        press('x');
        expect(notifier.show).toHaveBeenCalledWith(
            expect.objectContaining({tag: 'keystroke.fired'}),
        );
    });

    it('tags the pending-sequence banner keystroke.pending', () => {
        registry.register({sequence: ['g', 'g'], description: 'Top', handler: vi.fn()});
        press('g');
        expect(notifier.show).toHaveBeenCalledWith(
            expect.objectContaining({tag: 'keystroke.pending'}),
        );
    });

    it('tags the pass-through arm and its confirmation keystroke.pass-through', () => {
        press('v', {ctrlKey: true});
        expect(notifier.show).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({tag: 'keystroke.pass-through'}),
        );
        press('x');
        expect(notifier.show).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                tag: 'keystroke.pass-through',
                markdown: 'passed `x` to the page',
            }),
        );
    });
});
