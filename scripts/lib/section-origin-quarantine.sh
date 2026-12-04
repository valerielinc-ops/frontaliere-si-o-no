#!/usr/bin/env bash
# Shell side of scripts/lib/section-origin-quarantine.mjs. Sourced, never
# executed. SECTION_ORIGIN_QUARANTINE is the comma list of <section>-<locale>
# pairs that ONE live resolution (job resolve-publish-plan) proved absent for
# this publisher run. Unset or empty means no quarantine: normal behaviour.

# section_origin_quarantined <section> <locale>
section_origin_quarantined() {
  case ",${SECTION_ORIGIN_QUARANTINE:-}," in
    *",$1-$2,"*) return 0 ;;
  esac
  return 1
}

# Marker of a quarantined section whose publication copy was staged for the
# validation artifacts. Deliberately NOT named shard-ok-*: nothing was pushed.
section_origin_quarantine_marker() {
  printf '%s/shard-quarantine-staged-%s-%s' "$1" "$2" "$3"
}
