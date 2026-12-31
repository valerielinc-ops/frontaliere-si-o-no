// Explicit declaration for national search pages intentionally kept out of the
// index by relatedSearchClustersPlugin: `decideClusterEmission().noindex`, i.e.
// below the inventory floor, in the inert traffic band, or without Search
// Console demand. Same contract as jobBoardNoindexTargetMarker.mjs: the
// producer declares, the Bing frontier crawler reads one shared literal and
// additionally requires the exact route shape. Keep this module
// Node-compatible, the crawler imports it without a TypeScript loader.
export const SEARCH_CLUSTER_NOINDEX_TARGET_MARKER = '<!--SEARCH_CLUSTER_NOINDEX_TARGET-->';
