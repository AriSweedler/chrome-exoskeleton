import {test, expect} from '@exo-e2e/fixtures';
import type {BrowserContext, Page} from '@playwright/test';
import {openFixturePage, waitForKeybindings} from '@exo-e2e/helpers';
import {
    PR_CHANGES_URL,
    PR_FILES,
    PR_STACKED_HTML,
    STACKED_PINNED_TOP,
    anchor,
} from './fixture-pages';

/**
 * The pin under a stacked sticky header.
 *
 * GitHub's Files changed page has two sticky bars over the files — the PR
 * toolbar and the file-header bar under it — so a pinned file rests below
 * both. Measuring the cover near the target instead of from the top of the
 * viewport gave two answers 59px apart depending on which side of the stack
 * the file was on, and the pin chased them every frame for the whole settle
 * window: the page shuddered instead of holding.
 *
 * These run the real content script, because only a real browser lays out
 * sticky chrome and runs the pin's frame loop.
 */

/** Sample window.scrollY every frame, so a bounce is visible as a trace. */
const startRecording = (page: Page) =>
    page.evaluate(() => {
        const samples: number[] = [];
        (window as unknown as {__scrolls: number[]}).__scrolls = samples;
        const t0 = performance.now();
        const tick = () => {
            samples.push(Math.round(window.scrollY));
            if (performance.now() - t0 < 1500) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });

const readRecording = (page: Page) =>
    page.evaluate(() => (window as unknown as {__scrolls: number[]}).__scrolls ?? []);

/** How many times the scroll direction reversed, ignoring sub-pixel noise. */
function reversals(samples: number[]): number {
    let last = samples[0] ?? 0;
    let dir = 0;
    let count = 0;
    for (const y of samples) {
        const d = y - last;
        if (Math.abs(d) < 2) continue;
        const sign = Math.sign(d);
        if (dir !== 0 && sign !== dir) count++;
        dir = sign;
        last = y;
    }
    return count;
}

const openStacked = (context: BrowserContext): Promise<Page> =>
    openFixturePage(context, PR_CHANGES_URL, PR_STACKED_HTML);

const headerTop = (page: Page, id: string) =>
    page.evaluate((id) => document.getElementById(id)!.getBoundingClientRect().top, id);

const isCollapsed = (page: Page, id: string) =>
    page.evaluate(
        (id) => document.getElementById(id)!.querySelector('svg.octicon-chevron-right') !== null,
        id,
    );

const FIRST = anchor(PR_FILES[0]!.path);

test('the opening pin clears the whole sticky stack and holds still', async ({context}) => {
    const page = await openStacked(context);
    await waitForKeybindings(page);

    // Below both bars, not just the toolbar.
    await expect.poll(() => headerTop(page, FIRST)).toBeCloseTo(STACKED_PINNED_TOP, 0);

    await startRecording(page);
    await page.waitForTimeout(1500);
    expect(reversals(await readRecording(page))).toBeLessThanOrEqual(1);
    expect(await headerTop(page, FIRST)).toBeCloseTo(STACKED_PINNED_TOP, 0);
});

test('closing the pinned file holds the page still', async ({context}) => {
    const page = await openStacked(context);
    await waitForKeybindings(page);
    await expect.poll(() => headerTop(page, FIRST)).toBeCloseTo(STACKED_PINNED_TOP, 0);

    await startRecording(page);
    await page.keyboard.press('h');
    await expect.poll(() => isCollapsed(page, FIRST)).toBe(true);
    await page.waitForTimeout(1500);

    expect(reversals(await readRecording(page))).toBeLessThanOrEqual(1);
    expect(await headerTop(page, FIRST)).toBeCloseTo(STACKED_PINNED_TOP, 0);
});

test('advancing to the next file is one jump, not a bounce', async ({context}) => {
    const page = await openStacked(context);
    await waitForKeybindings(page);
    await expect.poll(() => headerTop(page, FIRST)).toBeCloseTo(STACKED_PINNED_TOP, 0);

    await startRecording(page);
    await page.keyboard.press('Shift+J');
    await page.waitForTimeout(1500);

    expect(reversals(await readRecording(page))).toBeLessThanOrEqual(1);
    expect(await headerTop(page, anchor(PR_FILES[2]!.path))).toBeCloseTo(STACKED_PINNED_TOP, 0);
});
