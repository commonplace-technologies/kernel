/**
 * Text written when a module evaluates (a constant such as a hint or a
 * notice), which cannot wait for the English catalog to load with the
 * edit lane: these read it from a static import. A module that uses them
 * carries the catalog, so none may sit on a host's first paint
 * (`messages.test.ts` holds `HalfEdgeMesh` to that).
 * @internal
 */
import { MESSAGES_EN } from './messagesEn';
import { registerEnglishCatalog, renderSaid, sentences, type RenderOptions, type Said } from './say';

/**
 * {@link sentences}, with the English catalog registered first.
 * @internal
 */
export function sentencesAtLoad(said: Said, opts?: RenderOptions): string {
    registerEnglishCatalog(MESSAGES_EN);
    return sentences(said, opts);
}

/**
 * {@link renderSaid}, with the English catalog registered first.
 * @internal
 */
export function renderSaidAtLoad(said: Said, opts?: RenderOptions): { message: string; detail?: string } {
    registerEnglishCatalog(MESSAGES_EN);
    return renderSaid(said, opts);
}

// What a module that uses these also needs, so it imports one module.
export { say, sentences } from './say';
