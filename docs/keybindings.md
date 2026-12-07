# Keybindings

`@exo/lib/keybindings` is the page-side keyboard engine every plugin registers into: data-driven shortcuts with an auto-generated `?` help overlay. It is a standalone library (no other project imports) so it can be extracted as a package.

## Features

- **Data-driven**: Define keybindings as objects with key, description, and handler
- **Auto-generated help**: Press `?` to see all available keybindings
- **Context grouping**: Group related keybindings by context (e.g., "GitHub", "Docs")
- **Smart filtering**: Automatically ignores INPUT/TEXTAREA elements
- **Modifier support**: Support for Ctrl, Shift, Alt, and Meta keys
- **Multi-keystroke sequences**: vim-style chords like `gg` (see below)
- **Guards**: a `when` predicate makes a binding transparent until it applies
- **Pass-through**: Ctrl+V hands the next keystroke to the page untouched
- **Silent bindings**: `silent: true` skips the keystroke announcement (for keys held under auto-repeat)
- **Help groups**: bindings of one context sharing a `helpGroup` show in the help overlay as one row (`g 1 … g 9`) that a click expands into the members' own clickable rows
- **Tagged banners**: every banner the registry shows carries a tag under `keystroke`, so a host can mute them as a family (see below)

## Basic Usage

### 1. Import the keybinding registry

```typescript
import {keybindings} from '@exo/lib/keybindings';
```

### 2. Register keybindings

```typescript
keybindings.registerAll([
    {
        key: 'e',
        description: 'Toggle execution details',
        handler: () => toggleExecution(),
        context: 'Deploys',
    },
    {
        key: 'x',
        description: 'Show active execution',
        handler: () => displayActiveExecution(),
        context: 'Deploys',
    },
]);
```

### 3. Start listening

```typescript
keybindings.listen();
```

### 4. Clean up when done

```typescript
// Unregister specific keybindings
keybindings.unregister('e');
keybindings.unregister('x');

// Stop listening
keybindings.unlisten();
```

## Keybinding Object Structure

```typescript
interface Keybinding {
    key?: string; // The key to press (e.g., 'e', 'Enter', '?')
    sequence?: string[]; // OR a multi-keystroke chord (e.g., ['g', 'g'])
    description: string; // Human-readable description
    handler: () => void; // Function to call when key is pressed
    modifiers?: {
        // Optional modifier keys (single-key bindings)
        ctrl?: boolean;
        shift?: boolean;
        alt?: boolean;
        meta?: boolean; // Command on Mac, Windows key on PC
    };
    context?: string; // Optional grouping (e.g., "GitHub", "Docs")
    when?: () => boolean; // Optional guard: while false the key falls through to the page
    silent?: boolean; // Skip the "exo keystroke" announcement
    helpGroup?: string; // Collapse with same-named bindings into one expandable help row
}
```

Exactly one of `key` and `sequence` must be set.

## Multi-Keystroke Sequences

```typescript
keybindings.register({
    sequence: ['g', 'g'], // steps: plain keys or 'shift+g' / 'ctrl+x'
    description: 'Go to the top',
    handler: () => goToTop(),
    context: 'My Feature',
});
// Clean up with: keybindings.unregisterSequence(['g', 'g'])
```

Behavior:

- A key that starts a registered sequence is **swallowed** (the page never
  sees it) and shows a **pending** banner. The next keystrokes either extend
  the chord, complete it (handler fires, announced as `` `gg` ``), or abandon
  it — an aborting key is then processed normally, as if pressed fresh.
- A pending chord expires after ~1.2s (`SEQUENCE_TTL_MS`), when the banner is
  dismissed, when a key goes to an input field, or when pass-through arms.
- **A single binding always wins over a sequence starting with the same
  key** — that sequence would be unreachable (the registry warns).
- Because prefix keys are swallowed, don't register sequences whose first
  key a host page uses as its own prefix (e.g. GitHub's `g`-navigation) on
  that page.
- `Escape` is reserved (closes the help overlay) and cannot be a step.
- Sequences appear in the `?` help overlay as their concatenated keys
  (`gg`).

## Examples

### Simple keybinding (no modifiers)

```typescript
keybindings.register({
    key: 'v',
    description: 'Mark current file as viewed',
    handler: () => markFileAsViewed(),
    context: 'GitHub PR',
});
```

### With modifier keys

```typescript
keybindings.register({
    key: 's',
    description: 'Save document',
    handler: () => saveDocument(),
    modifiers: {ctrl: true},
    context: 'Editor',
});
```

### Using in a React component

```typescript
import { useEffect } from 'react';
import {keybindings} from '@exo/lib/keybindings';

export function MyComponent() {
    useEffect(() => {
        // Register keybindings when component mounts
        keybindings.registerAll([
            {
                key: 'a',
                description: 'Action A',
                handler: () => console.log('Action A'),
                context: 'My Feature'
            },
            {
                key: 'b',
                description: 'Action B',
                handler: () => console.log('Action B'),
                context: 'My Feature'
            }
        ]);
        keybindings.listen();

        // Clean up when component unmounts
        return () => {
            keybindings.unregister('a');
            keybindings.unregister('b');
            keybindings.unlisten();
        };
    }, []);

    return <div>My Component</div>;
}
```

## Banner Tags

The registry's notifier receives a `tag` with every banner, a dotted name
under one root so a host can mute the whole family or one branch of it:

| banner                                        | tag                         |
| --------------------------------------------- | --------------------------- |
| "exo keystroke" for a fired binding           | `keystroke.fired.<context>` |
| … for a binding with no `context`             | `keystroke.fired`           |
| pending sequence (`**pending** \`g\` …`)      | `keystroke.pending`         |
| pass-through armed / "passed `x` to the page" | `keystroke.pass-through`    |

`<context>` is the binding's `context` as a slug: lowercased, every run of
other characters one dash (`GitHub PR review` → `github-pr-review`). In the
exoskeleton the notifier is the toast library, whose mute filters match a tag
or any dotted ancestor of it (`keystroke` covers all four rows).

## Help Overlay

The help overlay is automatically available by pressing `?`. It:

- Groups keybindings by context
- Shows formatted key combinations (e.g., "Ctrl + S")
- Displays descriptions for each keybinding
- Has a filter input focused on open: typing narrows the rows by case-insensitive token subsequence over description, key and context (modifier words like "shift", "cmd", "option" match the glyphs)
- Quote a term to match the displayed key exactly and case-sensitively: `"G"` matches `⇧ + G` but not a plain `g`
- Keyboard navigation: Tab / Shift+Tab and ↑↓ move the highlight, Enter to run it
- Rows are clickable: clicking a row runs its binding; `Escape` or the backdrop closes it
- Follows the system light/dark theme and widens into columns on short screens

No additional setup required - it's built into the keybinding registry!

## Migration from Manual Event Listeners

### Before (manual switch statement):

```typescript
useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
        const target = event.target as HTMLElement;
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
            return;
        }

        const key = event.key.toLowerCase();

        switch (key) {
            case 'e':
                event.preventDefault();
                toggleExecution();
                break;
            case 'x':
                event.preventDefault();
                displayActiveExecution();
                break;
        }
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
        document.removeEventListener('keydown', handleKeyDown);
    };
}, []);
```

### After (with keybinding registry):

```typescript
useEffect(() => {
    keybindings.registerAll([
        {
            key: 'e',
            description: 'Toggle execution details',
            handler: toggleExecution,
            context: 'Deploys',
        },
        {
            key: 'x',
            description: 'Show active execution',
            handler: displayActiveExecution,
            context: 'Deploys',
        },
    ]);
    keybindings.listen();

    return () => {
        keybindings.unregister('e');
        keybindings.unregister('x');
        keybindings.unlisten();
    };
}, []);
```

## Benefits

1. **No switch statements**: Keybindings are data objects, not code
2. **Automatic documentation**: The help overlay shows all available keys
3. **Centralized management**: All keybindings go through the registry
4. **Context awareness**: Built-in filtering for input elements
5. **Discoverability**: Users can press `?` to see what keys are available
