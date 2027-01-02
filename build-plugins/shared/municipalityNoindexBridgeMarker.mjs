// Municipality pages below the content floor stay live at their own URL as a
// noindex/follow bridge (fiscal, French, Austrian and Liechtenstein border
// plugins). The declaration lets the published-page audit tell that choice from
// an indexability defect. Uppercase so the comment survives HTML minification.
export const MUNICIPALITY_NOINDEX_BRIDGE_MARKER = '<!--MUNICIPALITY_NOINDEX_BRIDGE-->';
