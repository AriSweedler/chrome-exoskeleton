import {Handler, type FormatContext} from '@exo/lib/richlink/base';
import {queryFirstText} from '@exo/lib/dom';

/**
 * GitHub's document.title on a PR page:
 * "<title> by <author> · Pull Request #<n> · <owner>/<repo>".
 * The title is lazy and the author is optional, so the regex backtracks to the
 * last " by " — a PR titled "Bump deps by dependabot" keeps all of itself.
 * The author is a login (no spaces), which is what stops a title that contains
 * " by " from being split there.
 */
const PR_DOCUMENT_TITLE = /^(?<title>.+?)(?: by [\w.\-[\]]+)? · Pull Request #\d+ · [^·]+$/u;

/** The PR title from GitHub's document.title, or undefined when it is not a PR page title. */
export function prTitleFromDocumentTitle(docTitle: string): string | undefined {
    const title = PR_DOCUMENT_TITLE.exec(docTitle)?.groups?.title.trim();
    return title || undefined;
}

export class GitHubHandler extends Handler {
    readonly label: string = 'GitHub PR';
    readonly priority: number = 10;

    // Path segment index for the PR number in /org/repo/pull/{number}
    protected static readonly PR_NUMBER_INDEX = 4;

    // `.markdown-title` and `.gh-header-title` are the classic layout; the
    // React layout prefixes a CSS-module class with `markdownTitle`.
    private static readonly TITLE_SELECTORS = [
        '.markdown-title',
        '.gh-header-title',
        '.js-issue-title',
        '[class*="markdownTitle"]',
    ];

    /** Extract the PR number from a GitHub PR URL, or undefined if not found. */
    protected parsePrNumber(url: string): string | undefined {
        const raw = new URL(url).pathname.split('/')[GitHubHandler.PR_NUMBER_INDEX];
        return raw && /^\d+$/.test(raw) ? raw : undefined;
    }

    canHandle(url: URL): boolean {
        if (url.hostname !== 'github.com') return false;

        // Expected: /org/repo/pull/number[/subpath]
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts.length < 4) return false;

        return parts[2] === 'pull' && !!this.parsePrNumber(url.href);
    }

    /** Strip sub-pages (/files, /changes, /commits, /checks, etc.), query, and fragment from GitHub PR URLs. */
    protected override getUrl({url}: FormatContext): string {
        const canonical = new URL(url);
        // Keep: /org/repo/pull/number (path segments 0–4)
        canonical.pathname = canonical.pathname.split('/').slice(0, 5).join('/');
        canonical.search = '';
        canonical.hash = '';
        return canonical.toString();
    }

    extractLinkText({url}: FormatContext): string {
        // The page DOM is the source of truth; document.title is the fallback
        // for layouts whose class names we don't know.
        const title =
            queryFirstText(GitHubHandler.TITLE_SELECTORS) ??
            prTitleFromDocumentTitle(document.title);
        if (!title) {
            return 'GitHub PR';
        }

        const prNumber = this.parsePrNumber(url);
        return prNumber ? `${title} (#${prNumber})` : title;
    }
}
