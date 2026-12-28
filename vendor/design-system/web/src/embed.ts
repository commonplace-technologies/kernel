export function isEmbedded(win: Pick<Window, 'self' | 'top'> | undefined = typeof window === 'undefined' ? undefined : window): boolean {
    if (!win)
        return false;
    try {
        return win.self !== win.top;
    }
    catch {
        return true;
    }
}
export function panelFromSearch(search: string): 'open' | 'folded' | null {
    const asked = new URLSearchParams(search).get('panel');
    return asked === 'open' || asked === 'folded' ? asked : null;
}
export function panelStartsOpen(search: string = typeof window === 'undefined' ? '' : window.location.search, embedded: boolean = isEmbedded()): boolean {
    const asked = panelFromSearch(search);
    return asked ? asked === 'open' : !embedded;
}
