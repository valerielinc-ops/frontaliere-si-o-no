// The Brefis vacancy index exposes a bounded multi-page listing and a declared
// total. The generator emits this contract, while runtime compatibility uses
// it to repair promoted legacy specs until the next cron rewrite.
//
// `maxPages` is a safety ceiling, not a target: the walk ends at the last page
// and a listing that still has a next link at the ceiling fails closed. The
// board lists 15 vacancies per page and already spans more than 10 pages
// (hu5qa group 23 stopped at page 10 with page 11 present), so 10 truncated the
// whole board and left the crawler broken with 150 candidates and 0 written.
export const BREFISPERSONAL_PAGINATION = Object.freeze({
  maxPages: 40,
  declaredTotalPattern: "Offene\\s+Stellen(?:\\s|&nbsp;|<[^>]+>)*([\\d'’.,]+)",
  minCoverage: 0.95,
  // The live index uses numbered /Vacancyboard/<n> anchors without rel=next.
  // The generic runtime follows this route only when a spec opts in explicitly.
  numberedPagePattern: "/Vacancyboard/(\\d+)$",
});
