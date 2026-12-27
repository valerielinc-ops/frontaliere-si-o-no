#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# scripts/lib/shard-git-helpers.sh — shared git-plumbing helpers for the
# section/locale/article shard push scripts (push-section-shard.sh,
# push-locale-shard.sh, compact-article-shard-history.sh). SOURCED, not
# executed (the standard shared-shell-library `source` convention).
#
# Issue #4881 (shard safety rails). Extracted because push-section-shard.sh
# and push-locale-shard.sh had two independent, byte-for-byte-duplicated
# copies of every function below (AGENTS.md #6) — fixing the bugs in one
# copy without extracting would have left the sibling's copy silently
# unfixed (exactly the class of drift #6 exists to prevent).
#
# shard_read_counter fixes a real, previously-live bug: both scripts read
# their `.shard-deploys` / `.shard-filecount` bookkeeping counters via
# `[ -f "$stage/.shard-deploys" ] && cat "$stage/.shard-deploys"` against a
# `git clone --filter=blob:none --no-checkout` clone. `--no-checkout` means
# `git help clone`'s "No checkout of HEAD is performed after the clone is
# complete" applies literally and universally (every transport) — NO
# working-tree file is EVER materialized on that clone, so the `[ -f ... ]`
# check was ALWAYS false. Concretely: `dcount` was always read as 0, so
# SHARD_HISTORY_CAP's orphan-flatten (meant to bound `.git` growth) has
# never actually fired for any section/locale shard, and `prev_n` (fetched
# via raw.githubusercontent.com, not from this clone at all) was fragile
# for a different reason (unauthenticated 60/hr rate limit + CDN staleness).
# `git show HEAD:<path>` reads the blob straight from the object graph
# regardless of checkout state — the pattern already proven correct in
# scripts/lib/push-article-shard-incremental.sh:185.
# ─────────────────────────────────────────────────────────────────────────────

# Resolve the helper directory while this file is sourced. Callers perform
# integrity checks after changing into a staging clone, so resolving
# BASH_SOURCE inside a function would reinterpret this relative source path
# against that clone.
SHARD_GIT_HELPERS_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

# shard_read_counter <clone_dir> <path-in-repo>
# Prints the numeric content of <path> at HEAD in <clone_dir>, or 0 if the
# path is absent, the clone has no commits yet, or the content isn't numeric.
# Returns non-zero when HEAD lists the marker but its blob cannot be read. A
# filtered clone can lazy-fetch the former case successfully or fail silently
# into the latter; those cases must not share the same "missing" value.
shard_read_counter() {
  local dir="$1" path="$2" val tree_entry
  if ! git -C "$dir" rev-parse -q --verify HEAD >/dev/null 2>&1; then
    printf '0'
    return 0
  fi
  if ! tree_entry="$(git -C "$dir" ls-tree HEAD -- "$path" 2>/dev/null)"; then
    echo "::error::cannot inspect shard marker $path in $dir" >&2
    return 1
  fi
  if [ -z "$tree_entry" ]; then
    printf '0'
    return 0
  fi
  if ! val="$(git -C "$dir" show "HEAD:$path" 2>/dev/null)"; then
    echo "::error::shard marker $path is listed at HEAD but its blob is unreadable (lazy-fetch failed)" >&2
    return 1
  fi
  # Older section pushes wrote the `wc -l` padding into this marker. Keep
  # reading those trees while all new writes use the canonical decimal form;
  # reject malformed internal whitespace instead of silently joining digits.
  val="${val#"${val%%[![:space:]]*}"}"
  val="${val%"${val##*[![:space:]]}"}"
  [[ "$val" =~ ^[0-9]+$ ]] || val=0
  printf '%s' "$val"
}

# shard_probe_remote_layout <clone_dir> <remote_layout_path>
# Return 0 when the _tree marker is absent, 1 when it is a readable tree, and
# 2 when the marker is present but its type cannot be read safely. `ls-tree`
# distinguishes an absent entry from an unreadable tree object; `cat-file`
# then proves that the advertised tree is actually available in the filtered
# clone. Callers must use the full overlay for the unknown result.
shard_probe_remote_layout() {
  local dir="$1" remote_layout_path="${2%/}/_tree"
  local tree_entry entry_type resolved_type
  SHARD_REMOTE_LAYOUT_PROBE_REASON=''

  if ! tree_entry="$(git -C "$dir" ls-tree HEAD -- "$remote_layout_path" 2>/dev/null)"; then
    SHARD_REMOTE_LAYOUT_PROBE_REASON='remote layout tree unreadable'
    return 2
  fi
  if [ -z "$tree_entry" ]; then
    return 0
  fi

  IFS=' ' read -r _ entry_type _ _ <<< "$tree_entry"
  if [ "$entry_type" != tree ]; then
    SHARD_REMOTE_LAYOUT_PROBE_REASON='remote layout marker has unexpected type'
    return 2
  fi
  if ! resolved_type="$(git -C "$dir" cat-file -t "HEAD:$remote_layout_path" 2>/dev/null)" \
    || [ "$resolved_type" != tree ]; then
    SHARD_REMOTE_LAYOUT_PROBE_REASON='remote layout tree unreadable'
    return 2
  fi
  return 1
}

# The apex records the source build SHA in the shard commit subject. Keep a
# matching tree marker so a build that emits the same served bytes still has a
# real, auditable publication event instead of looking stale forever.
shard_source_stamp() {
  printf '%s' "${GITHUB_SHA:-local}"
}

# shard_delta_manifest_sidecar <locale>
# The build manifest lives outside dist/. Delta mode carries a filtered,
# per-shard snapshot in the published tree so the next push has an atomic
# previous-manifest/base-tree pair. Full mode carries it only when the
# advisory verifier is enabled, so the canary compares the complete tree that
# delta would publish and primes the next delta run without changing payloads.
shard_delta_manifest_sidecar() {
  local locale="$1"
  printf '.deploy-manifest/v1/%s.jsonl' "$locale"
}

# shard_delta_report_missing_paths <check_name> <NUL path/reason pairs>
# Keep the fallback warning actionable without flooding the Actions log. The
# file deliberately stores the reason next to each path: a missing exact path
# may be an absent HEAD entry, a route-form mismatch, or a current payload that
# the filtered manifest does not cover.
shard_delta_report_missing_paths() {
  local check_name="$1" details_file="$2" path reason shown=0 count
  local limit="${SHARD_DELTA_DIAGNOSTIC_LIMIT:-10}"
  if ! [[ "$limit" =~ ^[0-9]+$ ]] || [ "$limit" -lt 1 ]; then limit=10; fi
  count="$(perl -0ne '$count += 1 if $_ ne q{}; END { print int(($count + 0) / 2) }' < "$details_file")"
  echo "shard delta: $check_name failed: missing=$count (showing up to $limit)" >&2
  while [ "$shown" -lt "$limit" ] && IFS= read -r -d '' path && IFS= read -r -d '' reason; do
    echo "shard delta: missing path=$path reason=$reason" >&2
    shown=$((shown + 1))
  done < "$details_file"
}

# shard_delta_map_path_list <input> <output> <layout> [scope_prefix]
# Delta manifests and source inventories remain canonical. Only paths written
# to or compared with the seeded Git index are mapped to the remote physical
# layout. Keep this bridge shared by unchanged checks, tombstones, and source
# updates so those three views cannot disagree about a hash-v1 target.
shard_delta_map_path_list() {
  local input="$1" output="$2" layout="${3:-canonical}" scope_prefix="${4:-}"
  local fanout_section
  [ -f "$input" ] || return 1
  case "$layout" in
    canonical)
      # Match map-paths semantics exactly: empty records are separators, not
      # paths. Keeping one here would shift the parallel source/target streams
      # consumed by shard_delta_apply_source_tree.
      perl -e '
        use strict;
        use warnings;
        local $/ = "\0";
        while (defined(my $path = <STDIN>)) {
          $path =~ s/\0\z//;
          print "$path\0" if $path ne q{};
        }
      ' < "$input" > "$output"
      ;;
    ticino-hash-v1|zurigo-hash-v1)
      fanout_section="${layout%-hash-v1}"
      node "$SHARD_GIT_HELPERS_DIR/ticino-tree-fanout.mjs" \
        map-paths "$fanout_section" "$scope_prefix" < "$input" > "$output"
      ;;
    *)
      SHARD_DELTA_REASON="unsupported delta path layout '$layout'"
      return 1
      ;;
  esac
}

# shard_manifest_snapshot <current_manifest> <scope> <source_root> <tool> <out_dir>
# Validates the current build manifest and writes the filtered snapshot used by
# a full fallback as well as by a successful delta. The Node tool owns the
# JSONL contract; bash only decides whether the result is safe to publish.
shard_manifest_snapshot() {
  local current="$1" scope="$2" source_root="$3" tool="$4" out_dir="$5"
  mkdir -p "$out_dir"
  if node "$tool" \
      --current="$current" \
      --scope="$scope" \
      --source-root="$source_root" \
      --out="$out_dir" \
      --snapshot-only; then
    return 0
  fi
  SHARD_DELTA_REASON='current manifest invalid or payload missing'
  return 1
}

# shard_delta_clone_and_prepare <stage> <repo> <current_manifest>
#   <sidecar_path> <scope> <source_root> <tool> <out_dir> <history_cap> <label>
#   [full_rewrite_threshold] [remote_layout_path] [remote_hash_layout]
# Clone the remote without checking out blobs, validate both manifest sides,
# and seed the index from HEAD. Return 0 only when the caller may apply a delta.
# Normal fallback reasons return 1 and are exposed in SHARD_DELTA_REASON. When
# remote_layout_path is supplied, the probe selects either canonical or the
# explicit hash-v1 path layout. An unreadable probe remains a full fallback;
# a readable hash-v1 remote keeps the manifest canonical and maps only index
# operations through shard_delta_map_path_list.
shard_delta_clone_and_prepare() {
  local stage="$1" repo="$2" current="$3" sidecar="$4" scope="$5"
  local source_root="$6" tool="$7" out_dir="$8" history_cap="$9" label="${10:-shard}"
  local full_rewrite_threshold="${11:-}" remote_layout_path="${12:-}"
  local remote_hash_layout="${13:-canonical}"
  local clone_err previous_manifest layout_probe_rc
  SHARD_DELTA_REASON=''
  SHARD_DELTA_REMOTE_LAYOUT_FANNED=0
  SHARD_DELTA_PATH_LAYOUT=canonical
  SHARD_DELTA_DCOUNT=0
  SHARD_DELTA_PREV_N=0
  SHARD_DELTA_FULL_REWRITE=0
  SHARD_DELTA_WRITE_ALL=0

  rm -rf "$stage"
  mkdir -p "$stage" "$out_dir"
  clone_err="$(mktemp)"
  if ! git clone -q --depth 1 --filter=blob:none --no-checkout "$repo" "$stage" 2>"$clone_err"; then
    echo "::warning::$label delta clone failure: $(cat "$clone_err")" >&2
    rm -f "$clone_err"
    SHARD_DELTA_REASON='clone failure'
    return 1
  fi
  rm -f "$clone_err"

  if ! git -C "$stage" rev-parse -q --verify HEAD >/dev/null 2>&1; then
    echo "$label delta: remote is empty — full fallback" >&2
    SHARD_DELTA_REASON='first push / remote empty'
    return 1
  fi

  if [ -n "$remote_layout_path" ]; then
    layout_probe_rc=0
    shard_probe_remote_layout "$stage" "$remote_layout_path" || layout_probe_rc=$?
    case "$layout_probe_rc" in
      0) ;;
      1)
        SHARD_DELTA_REMOTE_LAYOUT_FANNED=1
        case "$remote_hash_layout" in
          ticino-hash-v1|zurigo-hash-v1) SHARD_DELTA_PATH_LAYOUT="$remote_hash_layout" ;;
          *)
            SHARD_DELTA_REASON="remote hash-fanned layout conflicts with registry layout '$remote_hash_layout'"
            return 1
            ;;
        esac
        ;;
      *)
        SHARD_DELTA_REASON="${SHARD_REMOTE_LAYOUT_PROBE_REASON:-remote layout probe unreadable}"
        return 1
        ;;
    esac
  fi

  if ! SHARD_DELTA_DCOUNT="$(shard_read_counter "$stage" .shard-deploys)"; then
    SHARD_DELTA_REASON='shard deploy counter unreadable'
    return 1
  fi
  if ! SHARD_DELTA_PREV_N="$(shard_read_counter "$stage" .shard-filecount)"; then
    SHARD_DELTA_REASON='shard file counter unreadable'
    return 1
  fi
  if [ "$SHARD_DELTA_DCOUNT" -ge "$history_cap" ]; then
    SHARD_DELTA_REASON="history cap $history_cap reached"
    return 1
  fi
  if [ ! -s "$current" ]; then
    SHARD_DELTA_REASON='current manifest missing'
    return 1
  fi

  previous_manifest="$out_dir/previous.jsonl"
  if ! git -C "$stage" show "HEAD:$sidecar" > "$previous_manifest" 2>/dev/null; then
    SHARD_DELTA_REASON='previous manifest missing'
    return 1
  fi

  # Pages the fast lane wrote since a build last rendered them: their snapshot
  # entry describes other bytes. Only shards with kept pages have the file.
  rm -f "$out_dir/fast-pages.txt" "$out_dir/fast-kept.txt" "$out_dir/archive-changed-before.txt" "$out_dir/archive-changed.txt"
  if [ -n "$(git -C "$stage" ls-tree HEAD -- .shard-fast-pages)" ] \
     && ! git -C "$stage" show HEAD:.shard-fast-pages > "$out_dir/fast-pages.txt"; then
    SHARD_DELTA_REASON='list of the fast lane pages unreadable'
    return 1
  fi
  if [ -n "$(git -C "$stage" ls-tree HEAD -- .shard-archive-changed)" ] \
     && ! git -C "$stage" show HEAD:.shard-archive-changed > "$out_dir/archive-changed-before.txt"; then
    SHARD_DELTA_REASON='list of the changed archive pages unreadable'
    return 1
  fi

  if [ -n "$full_rewrite_threshold" ] && [ "$full_rewrite_threshold" != 0 ]; then
    if ! node "$tool" \
        --current="$current" \
        --previous="$previous_manifest" \
        --stage="$stage" \
        --fast-pages="$out_dir/fast-pages.txt" \
        --archive-changed="$out_dir/archive-changed-before.txt" \
        --scope="$scope" \
        --source-root="$source_root" \
        --out="$out_dir" \
        --full-rewrite-threshold="$full_rewrite_threshold"; then
      SHARD_DELTA_REASON='current or previous manifest invalid'
      return 1
    fi
    if [ ! -s "$out_dir/full-rewrite.txt" ]; then
      SHARD_DELTA_REASON='full rewrite plan marker missing'
      return 1
    fi
    IFS= read -r SHARD_DELTA_FULL_REWRITE < "$out_dir/full-rewrite.txt" || return 1
    case "$SHARD_DELTA_FULL_REWRITE" in
      0|1) ;;
      *) SHARD_DELTA_REASON='full rewrite plan marker invalid'; return 1 ;;
    esac
    if [ ! -s "$out_dir/write-all.txt" ]; then
      SHARD_DELTA_REASON='write-all plan marker missing'
      return 1
    fi
    IFS= read -r SHARD_DELTA_WRITE_ALL < "$out_dir/write-all.txt" || return 1
    case "$SHARD_DELTA_WRITE_ALL" in
      0|1) ;;
      *) SHARD_DELTA_REASON='write-all plan marker invalid'; return 1 ;;
    esac
    # Rollback without a revert: write every blob on any full rewrite again.
    if [ "${SHARD_DELTA_WRITE_ALL_MODE:-}" = legacy ]; then
      SHARD_DELTA_WRITE_ALL="$SHARD_DELTA_FULL_REWRITE"
    fi
  else
    if ! node "$tool" \
        --current="$current" \
        --previous="$previous_manifest" \
        --stage="$stage" \
        --fast-pages="$out_dir/fast-pages.txt" \
        --archive-changed="$out_dir/archive-changed-before.txt" \
        --scope="$scope" \
        --source-root="$source_root" \
        --out="$out_dir"; then
      SHARD_DELTA_REASON='current or previous manifest invalid'
      return 1
    fi
  fi

  if ! git -C "$stage" read-tree HEAD; then
    SHARD_DELTA_REASON='remote index initialization failed'
    return 1
  fi
  return 0
}

# shard_delta_add_file <stage> <source_file> <target_path>
# Compare against the remote-seeded index and update only when the source blob
# is new/different. This is the key distinction from `git add -A` on an empty
# no-checkout working tree.
shard_delta_add_file() {
  local stage="$1" source="$2" target="$3" old_oid new_oid blob_oid
  if [ "${source#/}" = "$source" ]; then source="$(pwd)/$source"; fi
  [ -f "$source" ] || return 1
  old_oid="$(git -C "$stage" -c core.quotePath=false ls-files --stage -z -- "$target" 2>/dev/null \
    | perl -0ne 'if (/^[^ ]+ ([0-9a-f]+) /) { print $1; exit }')"
  new_oid="$(git -C "$stage" hash-object --path="$target" "$source")" || return 1
  if [ "$old_oid" = "$new_oid" ]; then
    SHARD_DELTA_REUSED_FILES=$((SHARD_DELTA_REUSED_FILES + 1))
    return 0
  fi
  blob_oid="$(git -C "$stage" hash-object -w --path="$target" "$source")" || return 1
  git -C "$stage" update-index --add --cacheinfo "100644,$blob_oid,$target" || return 1
  SHARD_DELTA_CHANGED_FILES=$((SHARD_DELTA_CHANGED_FILES + 1))
  SHARD_DELTA_CONTENT_CHANGES=$((SHARD_DELTA_CONTENT_CHANGES + 1))
  return 0
}

# shard_delta_add_text <stage> <target_path> <content> [count_as_content]
shard_delta_add_text() {
  local stage="$1" target="$2" content="$3" count_change="${4:-1}"
  local old_oid new_oid blob_oid
  old_oid="$(git -C "$stage" -c core.quotePath=false ls-files --stage -z -- "$target" 2>/dev/null \
    | perl -0ne 'if (/^[^ ]+ ([0-9a-f]+) /) { print $1; exit }')"
  new_oid="$(printf '%s' "$content" | git -C "$stage" hash-object --stdin --path="$target")" || return 1
  if [ "$old_oid" = "$new_oid" ]; then return 0; fi
  blob_oid="$(printf '%s' "$content" | git -C "$stage" hash-object -w --stdin --path="$target")" || return 1
  git -C "$stage" update-index --add --cacheinfo "100644,$blob_oid,$target" || return 1
  if [ "$count_change" = 1 ]; then
    SHARD_DELTA_CONTENT_CHANGES=$((SHARD_DELTA_CONTENT_CHANGES + 1))
  fi
  return 0
}

# shard_count_files <directory>
# Counts regular files without letting a filename's bytes affect the count or
# the output format. The latter matters for `.shard-filecount`: full and delta
# must commit the same canonical decimal marker, not two `wc` spellings.
shard_count_files() {
  local dir="$1"
  find "$dir" -type f -print0 | perl -0ne '$count += 1; END { print $count + 0 }'
}

# shard_assert_source_paths_indexed <stage> <source_root> <target_prefix> <label> [layout]
# Every regular file emitted under <source_root> must be present at the same
# relative path under <target_prefix> in the staged Git index. A file-count
# floor cannot catch a route being replaced by a different file, so it can
# report a healthy copy while the sitemap's exact URL is absent. Compare the
# NUL-safe, byte-sorted path streams instead of materializing the whole source
# or index inventory in a shell array; locale shards can contain ~1M files.
# `layout=<section>-hash-v1` maps the canonical source paths through the same
# runtime-neutral fan-out helper used to stage the physical section tree. The
# index deliberately stores those paths under `_tree/<bucket>/<entry>`, so
# comparing the canonical list directly would reject every valid hash-fanned
# push. Extra indexed paths are allowed here: the physical _tree fan-out and
# service metadata deliberately add paths that are not in the source subtree.
shard_assert_source_paths_indexed() {
  local stage="$1" source_root="$2" target_prefix="$3" label="${4:-shard}"
  local layout="${5:-canonical}"
  local work source_records source_paths expected_paths mapped_paths index_records indexed_paths missing_file
  local missing_count shown path reason limit

  source_root="${source_root%/}"
  target_prefix="${target_prefix%/}"
  work="$(mktemp -d)" || return 1
  source_records="$work/source-records"
  source_paths="$work/source-paths"
  index_records="$work/index-records"
  indexed_paths="$work/indexed-paths"
  missing_file="$work/missing-paths"

  if ! find "$source_root" -type f -print0 > "$source_records"; then
    echo "::error::$label source path integrity check could not enumerate $source_root" >&2
    rm -rf "$work"
    return 1
  fi
  if ! perl -0e '
          use strict;
          use warnings;
          use bytes;
          my ($root, $out) = @ARGV;
          $root =~ s{/\z}{};
          open my $input, "<&", \*STDIN or die "open stdin: $!";
          open my $output, ">:raw", $out or die "open $out: $!";
          local $/ = "\0";
          while (defined(my $path = <$input>)) {
            chop $path;
            next if $path eq q{};
            die "source path outside source root" unless index($path, "$root/") == 0;
            print {$output} substr($path, length($root) + 1), "\0";
          }
          close $output or die "close $out: $!";
        ' "$source_root" "$source_paths" < "$source_records"; then
    echo "::error::$label source path integrity check could not normalize $source_root" >&2
    rm -rf "$work"
    return 1
  fi
  if ! LC_ALL=C sort -z -o "$source_paths" "$source_paths"; then
    echo "::error::$label source path integrity check could not sort $source_root" >&2
    rm -rf "$work"
    return 1
  fi
  expected_paths="$source_paths"
  case "$layout" in
    canonical) ;;
    ticino-hash-v1|zurigo-hash-v1)
      local fanout_section="${layout%-hash-v1}"
      mapped_paths="$work/expected-physical-paths"
      if ! node "$SHARD_GIT_HELPERS_DIR/ticino-tree-fanout.mjs" \
          map-paths "$fanout_section" < "$source_paths" > "$mapped_paths" \
          || ! LC_ALL=C sort -z -o "$mapped_paths" "$mapped_paths"; then
        echo "::error::$label source path integrity check could not map $fanout_section fan-out paths" >&2
        rm -rf "$work"
        return 1
      fi
      expected_paths="$mapped_paths"
      ;;
    *)
      echo "::error::$label source path integrity check received unsupported layout '$layout'" >&2
      rm -rf "$work"
      return 1
      ;;
  esac

  if ! git -C "$stage" -c core.quotePath=false ls-files --stage -z -- "$target_prefix/" > "$index_records"; then
    echo "::error::$label source path integrity check could not read the staged index" >&2
    rm -rf "$work"
    return 1
  fi
  if ! perl -0e '
      use strict;
      use warnings;
      use bytes;
      my ($input, $output) = @ARGV;
      open my $in, "<:raw", $input or die "open $input: $!";
      open my $out, ">:raw", $output or die "open $output: $!";
      local $/ = "\0";
      while (defined(my $record = <$in>)) {
        chop $record;
        next if $record eq q{};
        my $tab = index($record, "\t");
        die "index record without path separator" if $tab < 0;
        print {$out} substr($record, $tab + 1), "\0";
      }
      close $out or die "close $output: $!";
    ' "$index_records" "$indexed_paths"; then
    echo "::error::$label source path integrity check could not normalize the staged index" >&2
    rm -rf "$work"
    return 1
  fi
  if ! LC_ALL=C sort -z -o "$indexed_paths" "$indexed_paths"; then
    echo "::error::$label source path integrity check could not sort the staged index" >&2
    rm -rf "$work"
    return 1
  fi

  if ! perl -e '
      use strict;
      use warnings;
      use bytes;
      my ($expected_file, $indexed_file, $prefix, $missing_file) = @ARGV;
      $prefix =~ s{/\z}{};
      open my $expected_fh, "<:raw", $expected_file or die "open $expected_file: $!";
      open my $indexed_fh, "<:raw", $indexed_file or die "open $indexed_file: $!";
      open my $missing_fh, ">:raw", $missing_file or die "open $missing_file: $!";
      local $/ = "\0";
      my $expected = <$expected_fh>;
      my $indexed = <$indexed_fh>;
      my $indexed_path = q{};
      while (defined $expected) {
        chop $expected;
        my $target = $prefix eq q{} ? $expected : "$prefix/$expected";
        while (defined $indexed) {
          $indexed_path = $indexed;
          chop $indexed_path;
          last if $indexed_path ge $target;
          $indexed = <$indexed_fh>;
        }
        if (!defined($indexed) || $indexed_path ne $target) {
          print {$missing_fh} "$target\0source payload path missing from indexed tree\0";
        } else {
          $indexed = <$indexed_fh>;
        }
        $expected = <$expected_fh>;
      }
      close $missing_fh or die "close $missing_file: $!";
    ' "$expected_paths" "$indexed_paths" "$target_prefix" "$missing_file"; then
    echo "::error::$label source path integrity comparison failed" >&2
    rm -rf "$work"
    return 1
  fi

  if [ -s "$missing_file" ]; then
    missing_count="$(perl -0ne '$count += 1 if $_ ne q{}; END { print int(($count + 0) / 2) }' < "$missing_file")"
    limit="${SHARD_DELTA_DIAGNOSTIC_LIMIT:-10}"
    if ! [[ "$limit" =~ ^[0-9]+$ ]] || [ "$limit" -lt 1 ]; then limit=10; fi
    echo "::error::$label source path integrity failed: missing=$missing_count (showing up to $limit)" >&2
    shown=0
    while [ "$shown" -lt "$limit" ] \
      && IFS= read -r -d '' path \
      && IFS= read -r -d '' reason; do
      echo "::error::$label missing path=$path reason=$reason" >&2
      shown=$((shown + 1))
    done < "$missing_file"
    SHARD_DELTA_REASON='source payload path missing from indexed tree'
    rm -rf "$work"
    return 1
  fi

  rm -rf "$work"
  return 0
}

# shard_index_has_content_changes <stage>
# A NUL-safe equivalent of the old quiet diff check. `--name-only -z` keeps the
# path transport lossless even though the result is consumed only as a boolean.
shard_index_has_content_changes() {
  local stage="$1" work diff_list git_status diff_status
  work="$(mktemp -d)" || return 2
  diff_list="$work/diff.list"
  # Keep Git's status separate from the empty-diff status. A failed diff must
  # publish conservatively; it must never look like a successful empty diff.
  if git -C "$stage" -c core.quotePath=false diff --cached --name-only -z -- \
      . ':!.shard-deploys' ':!.shard-filecount' > "$diff_list"; then
    git_status=0
  else
    git_status=$?
  fi
  if [ "$git_status" -ne 0 ]; then
    rm -rf "$work"
    return 2
  fi
  if perl -0ne '$found = 1; END { exit($found ? 0 : 1) }' < "$diff_list"; then
    diff_status=0
  else
    diff_status=$?
  fi
  rm -rf "$work"
  return "$diff_status"
}

# shard_delta_check_unchanged_payload_paths <stage> <scope_prefix>
#   <unchanged_file_list>
# Every file in this list was classified as manifest-covered and unchanged by
# the current-vs-sidecar plan, so shard_delta_apply_source_tree intentionally
# does not hash or add it. It MUST already exist in the seeded HEAD index. A
# missing exact path would otherwise produce a green but incomplete shard.
# Route-form aliases are reported separately because x/, x/index.html, and
# x.html are different published files even when they describe one route.
shard_delta_check_unchanged_payload_paths() {
  local stage="$1" scope_prefix="$2" unchanged_file_list="$3"
  local layout="${4:-canonical}"
  local work index_dump missing_file mapped_unchanged
  [ -n "$unchanged_file_list" ] && [ -f "$unchanged_file_list" ] || return 0
  [ -s "$unchanged_file_list" ] || return 0

  work="$(mktemp -d)" || return 1
  index_dump="$work/index.dump"
  missing_file="$work/missing-unchanged"
  mapped_unchanged="$work/mapped-unchanged"
  if ! shard_delta_map_path_list "$unchanged_file_list" "$mapped_unchanged" "$layout"; then
    rm -rf "$work"
    return 1
  fi
  if [ -n "$scope_prefix" ]; then
    if ! git -C "$stage" -c core.quotePath=false ls-files --stage -z -- "$scope_prefix/" > "$index_dump"; then
      rm -rf "$work"
      return 1
    fi
  elif ! git -C "$stage" -c core.quotePath=false ls-files --stage -z > "$index_dump"; then
    rm -rf "$work"
    return 1
  fi
  if ! perl -e '
      use strict;
      use warnings;

      my ($index_file, $unchanged_file, $scope_prefix, $missing_file) = @ARGV;
      my (%indexed, @unchanged);
      my $nul = "\0";

      sub read_nul_records {
        my ($file, $callback) = @_;
        open my $handle, "<:raw", $file or die "open $file: $!";
        local $/ = $nul;
        while (defined(my $record = <$handle>)) {
          chop $record;
          next if $record eq q{};
          $callback->($record);
        }
        close $handle or die "close $file: $!";
      }

      read_nul_records($index_file, sub {
        my ($record) = @_;
        my $tab = index($record, "\t");
        die "index record without path separator" if $tab < 0;
        $indexed{substr($record, $tab + 1)} = 1;
      });
      read_nul_records($unchanged_file, sub { push @unchanged, $_[0] });

      open my $missing, ">:raw", $missing_file or die "open $missing_file: $!";
      for my $relative (@unchanged) {
        my $target = $scope_prefix eq q{} ? $relative : "$scope_prefix/$relative";
        next if exists $indexed{$target};
        my $reason = "absent from indexed HEAD";
        my @aliases;
        if ($target =~ m{/index\.html\z}) {
          (my $base = $target) =~ s{/index\.html\z}{};
          @aliases = ($base, "$base.html");
        } elsif ($target =~ m{\.html\z}) {
          (my $base = $target) =~ s{\.html\z}{};
          @aliases = ("$base/index.html", $base);
        } else {
          @aliases = ("$target/index.html", "$target.html");
        }
        if (grep { exists $indexed{$_} } @aliases) {
          $reason = "different route form in indexed HEAD";
        }
        print {$missing} "$target$nul$reason$nul";
      }
      close $missing or die "close $missing_file: $!";
    ' "$index_dump" "$mapped_unchanged" "$scope_prefix" "$missing_file"; then
    rm -rf "$work"
    return 1
  fi
  if [ -s "$missing_file" ]; then
    shard_delta_report_missing_paths 'unchanged payload check' "$missing_file"
    SHARD_DELTA_REASON='unchanged payload missing from indexed HEAD'
    rm -rf "$work"
    return 1
  fi
  rm -rf "$work"
  return 0
}

# shard_delta_remove_stale_payload_paths <stage> <scope_prefix>
#   <payload_file_list> <removed_file> [require_tombstones]
#   [manifest_covered_file_list]
# The seeded index is the previous inventory. Remove every tracked payload
# path under the scope that is absent from the current payload list, including
# unmanifested files and children of a still-live manifest page. Root service
# files are handled separately by the caller and are never part of this set.
# A removed manifest key may still map to a replacement key's payload (for
# example a trailing-slash active-job key replaced by a legacy-slug bridge).
# Such a tombstone is a logged no-op when no related target exists in the
# indexed HEAD, when the current manifest covers the retained payload, or when
# the current payload is deliberately unmanifested and will be overlaid by the
# source pass. Only a route-form mismatch in the indexed HEAD is a cross-check
# failure.
# Callers run this pass before shard_delta_apply_source_tree so “absent from
# HEAD” cannot be masked by a newly added current payload.
# One raw parser emits all deletion records and, by default, cross-checks every
# manifest tombstone before one index-info update. The advisory verifier passes
# 0 when no previous sidecar exists and derives deletions from the old index.
shard_delta_remove_stale_payload_paths() {
  local stage="$1" scope_prefix="$2" payload_file_list="$3" removed_file="$4"
  local require_tombstones="${5:-1}"
  local manifest_payload_file="${6:-}"
  local layout="${7:-canonical}"
  local work index_dump delete_info count_file missing_file missing_reason_file
  local noop_file noop_reason_file removed_count noop_reason
  local mapped_payload mapped_manifest_payload mapped_removed
  # This pass runs once per shard before source application. Reset the
  # per-plan counters here so a multi-shard deploy cannot inherit removals
  # from the preceding locale/section shard.
  SHARD_DELTA_REMOVED_FILES=0
  SHARD_DELTA_CONTENT_CHANGES=0
  [ -f "$payload_file_list" ] || return 1
  [ -f "$removed_file" ] || return 1
  if [ "$require_tombstones" = 1 ]; then
    if [ -z "$manifest_payload_file" ] || [ ! -f "$manifest_payload_file" ]; then
      SHARD_DELTA_REASON='manifest-covered payload inventory missing'
      return 1
    fi
  else
    [ -n "$manifest_payload_file" ] || manifest_payload_file="$payload_file_list"
    [ -f "$manifest_payload_file" ] || manifest_payload_file="$payload_file_list"
  fi
  work="$(mktemp -d)" || return 1
  index_dump="$work/index.dump"
  delete_info="$work/delete.info"
  count_file="$work/count"
  missing_file="$work/missing-tombstones"
  missing_reason_file="$work/missing-tombstone-details"
  noop_file="$work/noop-tombstones"
  noop_reason_file="$work/noop-tombstone-details"
  mapped_payload="$work/mapped-payload"
  mapped_manifest_payload="$work/mapped-manifest-payload"
  mapped_removed="$work/mapped-removed"
  if ! shard_delta_map_path_list "$payload_file_list" "$mapped_payload" "$layout" \
    || ! shard_delta_map_path_list "$manifest_payload_file" "$mapped_manifest_payload" "$layout" \
    || ! shard_delta_map_path_list "$removed_file" "$mapped_removed" "$layout" "$scope_prefix"; then
    rm -rf "$work"
    return 1
  fi
  if [ -n "$scope_prefix" ]; then
    if ! git -C "$stage" -c core.quotePath=false ls-files --stage -z -- "$scope_prefix/" > "$index_dump"; then
      rm -rf "$work"
      return 1
    fi
  elif ! git -C "$stage" -c core.quotePath=false ls-files --stage -z > "$index_dump"; then
    rm -rf "$work"
    return 1
  fi
  if ! perl -e '
      use strict;
      use warnings;

      my ($index_file, $payload_file, $manifest_payload_file, $removed_file,
          $scope_prefix, $delete_info_file, $count_file, $missing_file,
          $missing_reason_file, $noop_file, $noop_reason_file) = @ARGV;
      my (%live, %manifest_live, %removed, %found, %index_related,
          %live_related, %manifest_live_related);
      my $nul = "\0";

      sub read_nul_records {
        my ($file, $callback) = @_;
        open my $handle, "<:raw", $file or die "open $file: $!";
        local $/ = $nul;
        while (defined(my $record = <$handle>)) {
          chop $record;
          next if $record eq q{};
          $callback->($record);
        }
        close $handle or die "close $file: $!";
      }

      read_nul_records($payload_file, sub {
        my ($relative) = @_;
        my $target = $scope_prefix eq q{} ? $relative : "$scope_prefix/$relative";
        $live{$target} = 1;
      });
      read_nul_records($manifest_payload_file, sub {
        my ($relative) = @_;
        my $target = $scope_prefix eq q{} ? $relative : "$scope_prefix/$relative";
        $manifest_live{$target} = 1;
      });
      read_nul_records($removed_file, sub {
        my ($path) = @_;
        $path =~ s{/+\z}{};
        $removed{$path} = 1 if $path ne q{};
      });

      my $route_related = sub {
        my ($target, $removed_path) = @_;
        my $base = $removed_path;
        $base =~ s{/+\z}{};
        return 0 if $base eq q{};
        return 1 if $target eq $base
          || $target eq "$base/index.html"
          || $target eq "$base.html"
          || index($target, "$base/") == 0;
        return 0;
      };

      # Keys of %removed for which $route_related->($target, key) holds.
      # Equivalent by construction: a non-empty base matches when it equals
      # $target, equals $target without ".html" ($target eq "$base.html"),
      # or is a prefix followed by "/" (covers "$base/index.html" too).
      my $route_related_keys = sub {
        my ($target) = @_;
        my %hit;
        $hit{$target} = 1 if exists $removed{$target};
        if (length($target) > 5 && substr($target, -5) eq q{.html}) {
          my $stem = substr($target, 0, -5);
          $hit{$stem} = 1 if exists $removed{$stem};
        }
        my $pos = index($target, q{/});
        while ($pos >= 0) {
          my $prefix = substr($target, 0, $pos);
          $hit{$prefix} = 1 if $prefix ne q{} && exists $removed{$prefix};
          $pos = index($target, q{/}, $pos + 1);
        }
        return keys %hit;
      };

      open my $delete_handle, ">:raw", $delete_info_file or die "open $delete_info_file: $!";
      open my $missing_handle, ">:raw", $missing_file or die "open $missing_file: $!";
      open my $missing_reason_handle, ">:raw", $missing_reason_file or die "open $missing_reason_file: $!";
      open my $noop_handle, ">:raw", $noop_file or die "open $noop_file: $!";
      open my $noop_reason_handle, ">:raw", $noop_reason_file or die "open $noop_reason_file: $!";
      my $matched = 0;

      my $mark_removed_candidates = sub {
        my ($path) = @_;
        my $candidate = $path;
        $found{$candidate} = 1 if exists $removed{$candidate};
        if ($candidate =~ s{/index\.html\z}{}) {
          $found{$candidate} = 1 if exists $removed{$candidate};
        } elsif ($candidate =~ s{\.html\z}{}) {
          $found{$candidate} = 1 if exists $removed{$candidate};
        }
        while ($candidate =~ s{/[^/]*\z}{}) {
          $found{$candidate} = 1 if exists $removed{$candidate};
        }
      };

      read_nul_records($index_file, sub {
        my ($record) = @_;
        my $tab = index($record, "\t");
        die "index record without path separator" if $tab < 0;
        my $target = substr($record, $tab + 1);
        my $is_service = $target eq q{.nojekyll}
          || $target eq q{CNAME}
          || $target eq q{404.html}
          || $target eq q{index.html}
          || $target eq q{.shard-deploys}
          || $target eq q{.shard-filecount}
          || index($target, q{.deploy-manifest/}) == 0
          || ($scope_prefix ne q{} && $target eq "$scope_prefix.html");
        return if $is_service;
        # Linear lookup: the removed keys route-related to $target are exactly
        # $target itself, $target minus a trailing ".html", and every prefix
        # of $target that ends right before a "/". Probing those in %removed
        # yields the same set as scanning every removed key through
        # $route_related, without the O(index x removed) scan that cost
        # ~710 s on the ticino-it shard (373k entries x 1.4k removals).
        for my $path ($route_related_keys->($target)) {
          $index_related{$path} = 1;
          $live_related{$path} = 1 if exists $live{$target};
          $manifest_live_related{$path} = 1 if exists $manifest_live{$target};
        }
        $mark_removed_candidates->($target);
        return if exists $live{$target};
        print {$delete_handle} "0 0000000000000000000000000000000000000000\t$target$nul";
        $matched += 1;
      });
      close $delete_handle or die "close $delete_info_file: $!";

      for my $path (sort keys %removed) {
        if (exists $live_related{$path} && !exists $manifest_live_related{$path}) {
          print {$noop_handle} "$path$nul";
          print {$noop_reason_handle} "$path$nul" . q{retained by current unmanifested payload; source overlay will replace it} . "$nul";
        } elsif (exists $manifest_live_related{$path}) {
          print {$noop_handle} "$path$nul";
          print {$noop_reason_handle} "$path$nul" . q{retained by current manifest payload} . "$nul";
        } elsif (exists $found{$path}) {
          next;
        } elsif (!exists $index_related{$path}) {
          print {$noop_handle} "$path$nul";
          print {$noop_reason_handle} "$path$nul" . q{absent from indexed HEAD} . "$nul";
        } else {
          print {$missing_handle} "$path$nul";
          print {$missing_reason_handle} "$path$nul" . q{different route form in indexed HEAD} . "$nul";
        }
      }
      close $missing_handle or die "close $missing_file: $!";
      close $missing_reason_handle or die "close $missing_reason_file: $!";
      close $noop_handle or die "close $noop_file: $!";
      close $noop_reason_handle or die "close $noop_reason_file: $!";
      open my $count_handle, ">:raw", $count_file or die "open $count_file: $!";
      print {$count_handle} "$matched\n";
      close $count_handle or die "close $count_file: $!";
    ' "$index_dump" "$mapped_payload" "$mapped_manifest_payload" "$mapped_removed" "$scope_prefix" \
      "$delete_info" "$count_file" "$missing_file" "$missing_reason_file" "$noop_file" "$noop_reason_file"; then
    rm -rf "$work"
    return 1
  fi
  if [ "$require_tombstones" = 1 ] && [ -s "$noop_file" ]; then
    while IFS= read -r -d '' tombstone \
        && IFS= read -r -d '' noop_reason; do
      echo "shard delta: manifest tombstone no-op for $tombstone (target already absent or retained by current payload; reason=$noop_reason)" >&2
    done < "$noop_reason_file"
  fi
  if [ "$require_tombstones" = 1 ] && [ -s "$missing_file" ]; then
    shard_delta_report_missing_paths 'manifest tombstone cross-check' "$missing_reason_file"
    SHARD_DELTA_REASON='manifest tombstone cross-check failed'
    rm -rf "$work"
    return 1
  fi
  removed_count="$(cat "$count_file")"
  if [ "$removed_count" -gt 0 ] && ! git -C "$stage" -c core.quotePath=false update-index -z --index-info < "$delete_info"; then
    rm -rf "$work"
    return 1
  fi
  SHARD_DELTA_REMOVED_FILES=$((SHARD_DELTA_REMOVED_FILES + removed_count))
  SHARD_DELTA_CONTENT_CHANGES=$((SHARD_DELTA_CONTENT_CHANGES + removed_count))
  rm -rf "$work"
  return 0
}

# shard_delta_remove_file <stage> <target_path>
shard_delta_remove_file() {
  local stage="$1" target="$2"
  if git -C "$stage" -c core.quotePath=false ls-files --stage -z -- "$target" 2>/dev/null \
      | perl -0ne '$found = 1; END { exit($found ? 0 : 1) }'; then
    git -C "$stage" -c core.quotePath=false update-index --force-remove -- "$target" || return 1
    SHARD_DELTA_REMOVED_FILES=$((SHARD_DELTA_REMOVED_FILES + 1))
    SHARD_DELTA_CONTENT_CHANGES=$((SHARD_DELTA_CONTENT_CHANGES + 1))
  fi
  return 0
}

# shard_delta_apply_source_tree <stage> <source_root> <target_prefix>
#   <changed_file_list> <unmanifested_file_list> <payload_file_list>
#   [write_all_hashed_objects] [layout]
# Manifest-covered paths arrive from shard-manifest-delta.mjs as a changed
# file list; all other payload paths arrive as a second list. Unchanged live
# paths stay as index entries pointing at the remote blobs and are never
# materialized. The two lists are joined, hashed in one batch, compared with
# one index dump, and applied with one index-info stream: there is no
# per-payload-file git process here.
shard_delta_apply_source_tree() {
  local stage="$1" source_root="$2" target_prefix="$3"
  local changed_file_list="$4" unmanifested_file_list="$5" payload_file_list="$6"
  local write_all_hashed_objects="${7:-0}"
  local layout="${8:-canonical}"
  local work candidate_list target_list metadata source_paths index_dump hashes
  local changed_sources index_info count_file source_count unmanifested_count changed_count
  [ -d "$source_root" ] || return 1
  source_root="$(cd "$source_root" && pwd)" || return 1
  [ -f "$changed_file_list" ] || return 1
  [ -f "$unmanifested_file_list" ] || return 1
  [ -f "$payload_file_list" ] || return 1
  SHARD_DELTA_SOURCE_FILES=0
  SHARD_DELTA_CHANGED_FILES=0
  SHARD_DELTA_UNMANIFESTED_FILES=0
  SHARD_DELTA_REUSED_FILES=0
  SHARD_DELTA_REMOVED_FILES="${SHARD_DELTA_REMOVED_FILES:-0}"
  SHARD_DELTA_CONTENT_CHANGES="${SHARD_DELTA_CONTENT_CHANGES:-0}"
  work="$(mktemp -d)" || return 1
  candidate_list="$work/candidates.list"
  target_list="$work/targets.list"
  metadata="$work/metadata.list"
  source_paths="$work/source-paths.list"
  index_dump="$work/index.dump"
  hashes="$work/hashes"
  changed_sources="$work/changed-sources.list"
  index_info="$work/index.info.list"
  count_file="$work/counts"

  if ! cp "$changed_file_list" "$candidate_list" \
    || ! cat "$unmanifested_file_list" >> "$candidate_list"; then
    rm -rf "$work"
    return 1
  fi
  if ! shard_delta_map_path_list "$candidate_list" "$target_list" "$layout"; then
    rm -rf "$work"
    return 1
  fi
  source_count="$(perl -0ne '$count += 1; END { print $count + 0 }' < "$payload_file_list")"
  SHARD_DELTA_SOURCE_FILES="${source_count:-0}"
  unmanifested_count="$(perl -0ne '$count += 1 if $_ ne q{}; END { print $count + 0 }' < "$unmanifested_file_list")"
  SHARD_DELTA_UNMANIFESTED_FILES="${unmanifested_count:-0}"

  if [ -s "$candidate_list" ]; then
    # Keep source and target paths as raw byte strings. The metadata stream is
    # two NUL-terminated fields per candidate; unlike whitespace/tab parsing,
    # this preserves Unicode, spaces, apostrophes, and embedded newlines.
    if ! perl -e '
        use strict;
        use warnings;
        my ($root, $prefix, $candidate_file, $target_file, $metadata_file, $source_file) = @ARGV;
        open my $input, "<:raw", $candidate_file or die "open $candidate_file: $!";
        open my $targets, "<:raw", $target_file or die "open $target_file: $!";
        open my $metadata, ">:raw", $metadata_file or die "open $metadata_file: $!";
        open my $sources, ">:raw", $source_file or die "open $source_file: $!";
        local $/ = "\0";
        while (defined(my $relative = <$input>)) {
          chop $relative;
          next if $relative eq q{};
          my $target_relative = <$targets>;
          die "target path list shorter than source path list" unless defined $target_relative;
          chop $target_relative;
          my $source = "$root/$relative";
          my $target = $prefix eq q{} ? $target_relative : "$prefix/$target_relative";
          # `git hash-object --stdin-paths` is newline-delimited and has no
          # NUL mode. Reject this otherwise valid Git path before building the
          # bridge rather than splitting it into multiple source paths.
          die "newline in payload path is unsupported by hash-object --stdin-paths: $relative\n"
            if index($relative, "\n") >= 0;
          print {$metadata} "$source\0$target\0";
          # `git hash-object --stdin-paths` has no NUL switch: it consumes one
          # literal path per line. Keep this bridge unquoted and byte-for-byte;
          # the NUL streams remain authoritative everywhere else.
          print {$sources} "$source\n";
        }
        die "target path list longer than source path list" if defined <$targets>;
        close $input or die "close $candidate_file: $!";
        close $targets or die "close $target_file: $!";
        close $metadata or die "close $metadata_file: $!";
        close $sources or die "close $source_file: $!";
      ' "$source_root" "$target_prefix" "$candidate_list" "$target_list" "$metadata" "$source_paths"; then
      rm -rf "$work"
      return 1
    fi
    if ! git -C "$stage" -c core.quotePath=false ls-files --stage -z > "$index_dump"; then
      rm -rf "$work"
      return 1
    fi
    # A near-total rewrite needs most candidate blobs anyway. Writing them in
    # this first batch avoids reopening every changed source in a second pass.
    if [ "$write_all_hashed_objects" = 1 ]; then
      if ! git -C "$stage" hash-object -w --stdin-paths < "$source_paths" > "$hashes"; then
        rm -rf "$work"
        return 1
      fi
    elif ! git -C "$stage" hash-object --stdin-paths < "$source_paths" > "$hashes"; then
      rm -rf "$work"
      return 1
    fi
    if ! perl -e '
        use strict;
        use warnings;
        my ($index_file, $metadata_file, $hash_file, $changed_file,
            $index_info_file, $count_file) = @ARGV;
        my %old_oid;
        my $nul = "\0";

        open my $index, "<:raw", $index_file or die "open $index_file: $!";
        {
          local $/ = $nul;
          while (defined(my $record = <$index>)) {
            chop $record;
            next if $record eq q{};
            my $tab = index($record, "\t");
            die "index record without path separator" if $tab < 0;
            my $header = substr($record, 0, $tab);
            my $path = substr($record, $tab + 1);
            my (undef, $oid) = split / /, $header, 3;
            $old_oid{$path} = $oid;
          }
        }
        close $index or die "close $index_file: $!";

        open my $metadata, "<:raw", $metadata_file or die "open $metadata_file: $!";
        my @fields;
        {
          local $/ = $nul;
          while (defined(my $field = <$metadata>)) {
            chop $field;
            push @fields, $field;
          }
        }
        close $metadata or die "close $metadata_file: $!";

        open my $hashes, "<:raw", $hash_file or die "open $hash_file: $!";
        my @oids;
        {
          local $/ = "\n";
          @oids = <$hashes>;
        }
        close $hashes or die "close $hash_file: $!";
        chomp @oids;
        die "metadata/hash count mismatch" if @fields / 2 != @oids;

        open my $changed, ">:raw", $changed_file or die "open $changed_file: $!";
        open my $index_info, ">:raw", $index_info_file or die "open $index_info_file: $!";
        my ($changed_count, $reused_count) = (0, 0);
        for (my $i = 0; $i < @oids; $i++) {
          my $source = $fields[$i * 2];
          my $target = $fields[$i * 2 + 1];
          my $oid = $oids[$i];
          if (defined $old_oid{$target} && $old_oid{$target} eq $oid) {
            $reused_count += 1;
          } else {
            # See the source-path bridge above: hash-object reads literal LF
            # records, while the index-info stream below is NUL-delimited.
            print {$changed} "$source\n";
            print {$index_info} "100644 $oid\t$target$nul";
            $changed_count += 1;
          }
        }
        close $changed or die "close $changed_file: $!";
        close $index_info or die "close $index_info_file: $!";
        open my $counts, ">:raw", $count_file or die "open $count_file: $!";
        print {$counts} "$changed_count $reused_count\n";
        close $counts or die "close $count_file: $!";
      ' "$index_dump" "$metadata" "$hashes" "$changed_sources" "$index_info" "$count_file"; then
      rm -rf "$work"
      return 1
    fi
    read -r changed_count source_count < "$count_file"
    if [ "$changed_count" -gt 0 ]; then
      if [ "$write_all_hashed_objects" != 1 ] \
          && ! git -C "$stage" hash-object -w --stdin-paths < "$changed_sources" >/dev/null; then
        rm -rf "$work"
        return 1
      fi
      if ! git -C "$stage" -c core.quotePath=false update-index -z --index-info < "$index_info"; then
        rm -rf "$work"
        return 1
      fi
    fi
    SHARD_DELTA_CHANGED_FILES="$changed_count"
    SHARD_DELTA_CONTENT_CHANGES=$((SHARD_DELTA_CONTENT_CHANGES + changed_count))
  fi
  SHARD_DELTA_REUSED_FILES=$((SHARD_DELTA_SOURCE_FILES - SHARD_DELTA_CHANGED_FILES))
  rm -rf "$work"
  return 0
}

# shard_delta_remove_manifest_sidecars <stage>
# The full overlay starts from an empty working tree, so it removes stale
# sidecars. A verification plan must model that same result before adding the
# one current snapshot (when a manifest is available).
shard_delta_remove_manifest_sidecars() {
  local stage="$1" path
  while IFS= read -r -d '' path; do
    [ -n "$path" ] || continue
    git -C "$stage" -c core.quotePath=false update-index --force-remove -- "$path" || return 1
  done < <(git -C "$stage" -c core.quotePath=false ls-files -z --name-only -- '.deploy-manifest/' 2>/dev/null)
  return 0
}

# shard_delta_verify_prepare <stage> <repo> <current_manifest> <sidecar>
#   <scope> <source_root> <tool> <out_dir> <history_cap> <label>
# Build a delta index without ever pushing it. This is advisory-only plumbing
# for SHARD_PUSH_VERIFY=1 in full mode. If the remote has no sidecar yet (the
# normal first canary after the flag was introduced), the verifier falls back
# to hashing the complete payload in one batch and lets the tombstone pass
# derive removals from the previous index. That still proves the tree contract
# without changing delta mode's stricter sidecar precondition.
shard_delta_verify_prepare() {
  local stage="$1" repo="$2" current="$3" sidecar="$4" scope="$5"
  local source_root="$6" tool="$7" out_dir="$8" history_cap="$9" label="${10:-shard}"
  local clone_err previous_manifest payload_root manifest_ready=0 require_tombstones=0
  local current_ok=0
  SHARD_VERIFY_REASON=''
  SHARD_VERIFY_SNAPSHOT=''
  SHARD_VERIFY_BASE_TREE=''
  SHARD_VERIFY_DCOUNT=0
  SHARD_VERIFY_PREV_N=0

  rm -rf "$stage" "$out_dir"
  if ! mkdir -p "$stage" "$out_dir"; then
    SHARD_VERIFY_REASON='verification staging directory unavailable'
    return 1
  fi

  # A valid current manifest gives us the same filtered payload lists as delta
  # mode and a sidecar snapshot to compare/publish. Missing/invalid manifests
  # remain advisory: the source payload is still sufficient to verify tree
  # equivalence, even though delta mode itself will fall back to full.
  if [ -s "$current" ] && shard_manifest_snapshot "$current" "$scope" "$source_root" "$tool" "$out_dir"; then
    manifest_ready=1
    current_ok=1
    SHARD_VERIFY_SNAPSHOT="$out_dir/snapshot.jsonl"
  fi
  payload_root="$source_root/$scope"
  if [ ! -d "$payload_root" ]; then
    SHARD_VERIFY_REASON='verification payload root missing'
    return 1
  fi
  if [ "$manifest_ready" != 1 ]; then
    rm -rf "$out_dir"
    if ! mkdir -p "$out_dir"; then
      SHARD_VERIFY_REASON='verification output directory unavailable'
      return 1
    fi
    # Perl's -0 reader keeps the NUL delimiter in $_; print the record as-is
    # after removing ./ so the source and mapped-target streams stay one-to-one.
    if ! ( cd "$payload_root" && find . -type f -print0 | perl -0ne 's#^\./##; print' ) > "$out_dir/payload-files.txt"; then
      SHARD_VERIFY_REASON='verification payload listing failed'
      return 1
    fi
    cp "$out_dir/payload-files.txt" "$out_dir/changed-files.txt"
    : > "$out_dir/unmanifested-files.txt"
    : > "$out_dir/removed.txt"
  fi

  clone_err="$(mktemp)"
  if ! git clone -q --depth 1 --filter=blob:none --no-checkout "$repo" "$stage" 2>"$clone_err"; then
    echo "::warning::$label verification clone failure: $(cat "$clone_err")" >&2
    rm -f "$clone_err"
    SHARD_VERIFY_REASON='verification clone failure'
    return 1
  fi
  rm -f "$clone_err"

  if git -C "$stage" rev-parse -q --verify HEAD >/dev/null 2>&1; then
    if ! SHARD_VERIFY_BASE_TREE="$(git -C "$stage" rev-parse 'HEAD^{tree}')"; then
      SHARD_VERIFY_REASON='verification base tree unavailable'
      return 1
    fi
    if ! SHARD_VERIFY_DCOUNT="$(shard_read_counter "$stage" .shard-deploys)"; then
      SHARD_VERIFY_REASON='verification shard deploy counter unreadable'
      return 1
    fi
    if ! SHARD_VERIFY_PREV_N="$(shard_read_counter "$stage" .shard-filecount)"; then
      SHARD_VERIFY_REASON='verification shard file counter unreadable'
      return 1
    fi
    # A full push flattens at the cap. Model its reset counters in the plan so
    # the comparison is about the published tree, not history bookkeeping.
    if [ "$SHARD_VERIFY_DCOUNT" -ge "$history_cap" ]; then SHARD_VERIFY_DCOUNT=0; fi
    if ! git -C "$stage" read-tree HEAD; then
      SHARD_VERIFY_REASON='verification index initialization failed'
      return 1
    fi
    previous_manifest="$out_dir/previous.jsonl"
    if [ "$current_ok" = 1 ] && git -C "$stage" show "HEAD:$sidecar" > "$previous_manifest" 2>/dev/null \
      && node "$tool" \
        --current="$current" \
        --previous="$previous_manifest" \
        --scope="$scope" \
        --source-root="$source_root" \
        --out="$out_dir"; then
      require_tombstones=1
    else
      # No previous sidecar is expected while full mode is still the default.
      # The payload list is the conservative baseline: every source file is
      # hashed and stale payload paths are treated as tombstones.
      cp "$out_dir/payload-files.txt" "$out_dir/changed-files.txt"
      : > "$out_dir/unmanifested-files.txt"
      : > "$out_dir/removed.txt"
      require_tombstones=0
    fi
  else
    # Empty bare remotes are a valid first-push case. Keep an empty index and
    # compare the full push against an all-add delta plan.
    if ! git -C "$stage" read-tree --empty; then
      SHARD_VERIFY_REASON='verification empty index initialization failed'
      return 1
    fi
    if ! SHARD_VERIFY_BASE_TREE="$(git -C "$stage" mktree < /dev/null)"; then
      SHARD_VERIFY_REASON='verification empty base tree unavailable'
      return 1
    fi
    cp "$out_dir/payload-files.txt" "$out_dir/changed-files.txt"
    : > "$out_dir/unmanifested-files.txt"
    : > "$out_dir/removed.txt"
    require_tombstones=0
  fi

  if ! shard_delta_check_unchanged_payload_paths \
      "$stage" "$scope" "$out_dir/unchanged-files.txt"; then
    SHARD_VERIFY_REASON="${SHARD_DELTA_REASON:-verification unchanged payload check failed}"
    return 1
  fi
  if ! shard_delta_remove_stale_payload_paths \
      "$stage" "$scope" "$out_dir/payload-files.txt" "$out_dir/removed.txt" "$require_tombstones" \
      "$out_dir/manifest-covered-files.txt"; then
    SHARD_VERIFY_REASON="${SHARD_DELTA_REASON:-verification tombstone application failed}"
    return 1
  fi
  if ! shard_delta_apply_source_tree \
      "$stage" "$payload_root" "$scope" \
      "$out_dir/changed-files.txt" \
      "$out_dir/unmanifested-files.txt" \
      "$out_dir/payload-files.txt"; then
    SHARD_VERIFY_REASON='verification source hashing failed'
    return 1
  fi
  return 0
}

# A project Pages origin has no custom domain. Apply the same rule to the
# delta index and its independently generated verification tree.
shard_delta_sync_cname() {
  local stage="$1" origin_host="$2"
  if [ -n "$origin_host" ]; then
    shard_delta_add_text "$stage" CNAME "$origin_host"
  else
    shard_delta_remove_file "$stage" CNAME
  fi
}

# shard_delta_verify_add_service_tree <stage> <origin_host> <index_content>
#   <home_source> <home_target> <notfound_source> <snapshot> <sidecar>
# Add the non-payload paths that both the full and delta pushers publish.
shard_delta_verify_add_service_tree() {
  local stage="$1" origin_host="$2" index_content="$3" home_source="$4"
  local home_target="$5" notfound_source="$6" snapshot="$7" sidecar="$8"
  shard_delta_remove_manifest_sidecars "$stage" || return 1
  shard_delta_add_text "$stage" .nojekyll '' || return 1
  shard_delta_sync_cname "$stage" "$origin_host" || return 1
  if [ -n "$home_target" ]; then
    if [ -n "$home_source" ] && [ -f "$home_source" ]; then
      shard_delta_add_file "$stage" "$home_source" "$home_target" || return 1
    else
      shard_delta_remove_file "$stage" "$home_target" || return 1
    fi
  fi
  if [ -n "$notfound_source" ] && [ -f "$notfound_source" ]; then
    shard_delta_add_file "$stage" "$notfound_source" 404.html || return 1
  else
    shard_delta_remove_file "$stage" 404.html || return 1
  fi
  shard_delta_add_text "$stage" index.html "$index_content" || return 1
  if [ -n "$snapshot" ] && [ -s "$snapshot" ]; then
    mkdir -p "$stage/$(dirname "$sidecar")" || return 1
    shard_delta_add_file "$stage" "$snapshot" "$sidecar" || return 1
  fi
  return 0
}

# shard_delta_verify_report <plan_stage> <base_tree> <plan_tree>
#   <actual_stage> <actual_tree> <tool> <shard_repo> <wall_plan>
# Compare after the real push. Every failure is advisory: the function emits a
# diagnostic and returns 0 so continue-on-error remains a last-resort safety
# net, not the verifier's control flow.
shard_delta_verify_report() {
  local plan_stage="$1" base_tree="$2" plan_tree="$3" actual_stage="$4"
  local actual_tree="$5" tool="$6" shard_repo="$7" wall_plan="$8"
  local work report safe_shard shard_display files adds mods dels mismatches
  shard_display="$shard_repo"
  case "$shard_display" in
    git@github.com:*) shard_display="${shard_display#git@github.com:}" ;;
    https://github.com/*) shard_display="${shard_display#https://github.com/}" ;;
  esac
  shard_display="${shard_display%.git}"
  work="$(mktemp -d)" || return 0
  report="$work/report.json"
  if ! git -C "$plan_stage" ls-tree -r -z --full-tree "$base_tree" > "$work/base.tree" \
    || ! git -C "$plan_stage" ls-tree -r -z --full-tree "$plan_tree" > "$work/plan.tree" \
    || ! git -C "$actual_stage" ls-tree -r -z --full-tree "$actual_tree" > "$work/actual.tree"; then
    echo "::warning::[shard-push-verify] could not list one of the trees for $shard_display"
    rm -rf "$work"
    return 0
  fi
  if ! node "$tool" \
      --base="$work/base.tree" \
      --plan="$work/plan.tree" \
      --actual="$work/actual.tree" \
      --out="$report" >/dev/null; then
    echo "::warning::[shard-push-verify] comparator failed for $shard_display (advisory)"
    rm -rf "$work"
    return 0
  fi
  files="$(jq -r '.files // 0' "$report" 2>/dev/null || echo 0)"
  adds="$(jq -r '.adds // 0' "$report" 2>/dev/null || echo 0)"
  mods="$(jq -r '.mods // 0' "$report" 2>/dev/null || echo 0)"
  dels="$(jq -r '.dels // 0' "$report" 2>/dev/null || echo 0)"
  mismatches="$(jq -r '.mismatchCount // 0' "$report" 2>/dev/null || echo 0)"
  echo "[shard-push-verify] shard=$shard_display mode=full plan=delta files=$files adds=$adds mods=$mods dels=$dels mismatches=$mismatches wall_plan=${wall_plan}s"
  if [[ "$mismatches" =~ ^[1-9][0-9]*$ ]]; then
    safe_shard="$(printf '%s' "$shard_display" | tr -c 'A-Za-z0-9._-' '_')"
    mkdir -p "$RUNNER_TEMP/shard-push-verify"
    cp "$report" "$RUNNER_TEMP/shard-push-verify/${safe_shard}.json" || true
    echo "::warning::[shard-push-verify] $shard_display has $mismatches tree mismatch(es); first 50:"
    jq -r '.mismatches[]? | "  \(.kind) path=\(.path) expected=\(.expected // "-") actual=\(.actual // "-")"' "$report" | head -n 50 || true
  fi
  rm -rf "$work"
  return 0
}

# shard_delta_count_files <stage> <path-prefix>
shard_delta_count_files() {
  local stage="$1" prefix="$2"
  git -C "$stage" -c core.quotePath=false ls-files -z -- "$prefix" 2>/dev/null \
    | perl -0ne '$count += 1; END { print $count + 0 }'
}

# True when the final indexed tree loses more than <pct> percent of its files.
shard_delta_shrink_exceeded() {
  local previous="$1" current="$2" pct="$3"
  [ "$previous" -gt 0 ] \
    && [ "$((current * 100))" -lt "$((previous * (100 - pct)))" ]
}

# shard_orphan_init <dir>
# Resets <dir> to a fresh, history-less git repo on branch `main`. Caller is
# responsible for populating the working tree and committing.
shard_orphan_init() {
  local dir="$1"
  git -C "$dir" init -q
  git -C "$dir" checkout -q -b main
}

# Credential helper used by shard_pat_push. The token is read from
# $SHARD_PUSH_TOKEN *inside* the helper, so it never lands in the remote URL
# (git echoes URLs back in its own error messages), never in argv (`ps` is
# world-readable on a runner) and never in a `set -x` trace of the push.
_SHARD_CRED_HELPER='!f() { test "$1" = get && printf "username=x-access-token\npassword=%s\n" "$SHARD_PUSH_TOKEN"; }; f'

# Normalize the PAT fallback delay before it reaches `sleep` or arithmetic.
# Bash 3.2 has integer-only arithmetic, while `sleep` accepts fractions; keep
# the fractional value for the wait and use awk for the bounded doubling.
shard_pat_retry_delay() {
  local raw="${SHARD_PAT_RETRY_DELAY:-${SHARD_PUSH_RETRY_DELAY:-5}}"
  awk -v raw="$raw" 'BEGIN {
    if (raw !~ /^[0-9]+([.][0-9]+)?$/) { print "5.000"; exit }
    value = raw + 0
    if (value > 300) value = 300
    printf "%.3f\n", value
  }'
}

shard_pat_retry_delay_double() {
  awk -v delay="$1" 'BEGIN {
    value = (delay + 0) * 2
    if (value > 300) value = 300
    printf "%.3f\n", value
  }'
}

# shard_https_push_url <shard_repo>
# Maps a GitHub SSH remote to its HTTPS equivalent (git@github.com:o/r.git →
# https://github.com/o/r.git; the ssh:// spelling too). An https:// remote is
# passed through unchanged. Anything else (local path, other host) returns 1:
# a GitHub token push only makes sense against github.com.
shard_https_push_url() {
  local repo="$1"
  case "$repo" in
    git@github.com:*)       printf 'https://github.com/%s' "${repo#git@github.com:}" ;;
    ssh://git@github.com/*) printf 'https://github.com/%s' "${repo#ssh://git@github.com/}" ;;
    https://github.com/*)   printf '%s' "$repo" ;;
    *) return 1 ;;
  esac
}

# shard_github_repo_owner <shard_repo>
# Extracts the canonical owner already present in a GitHub remote URL. This is
# deliberately URL-based: the owner map is the source of truth, and probing a
# repository path or inferring ownership from a redirect is unsafe after a
# repository transfer.
shard_github_repo_owner() {
  local repo="$1" url path
  url="$(shard_https_push_url "$repo")" || return 1
  path="${url#https://github.com/}"
  case "$path" in
    */*) printf '%s' "${path%%/*}" ;;
    *) return 1 ;;
  esac
}

# Owner of the editorial (articoli*) shard repos: the single corpus identity,
# scripts/lib/corpus-identity.json (field articleShardOwner), never a literal.
shard_article_shard_owner() {
  if [ -z "${CORPUS_ARTICLE_SHARD_OWNER:-}" ]; then
    CORPUS_ARTICLE_SHARD_OWNER="$(node "$SHARD_GIT_HELPERS_DIR/corpus-identity.mjs" articleShardOwner)" || return 1
  fi
  [ -n "$CORPUS_ARTICLE_SHARD_OWNER" ] || return 1
  printf '%s' "$CORPUS_ARTICLE_SHARD_OWNER"
}

# Fail closed before any Git transport to the former corpus-owned article
# shards. A local bare repository override remains available to isolated
# regression fixtures; no network remote can pass this exception.
shard_guard_legacy_article_shard_write() {
  local section="$1" remote="${2:-${SHARD_REPO_OVERRIDE:-}}" paused local_remote
  case "$section" in
    articolifrontaliere|articolisvizzera) ;;
    *) return 0 ;;
  esac

  if ! paused="$(node "$SHARD_GIT_HELPERS_DIR/../ci/lib/corpus-account-pause.mjs" --legacy-article-shard-writes)"; then
    echo "::error::cannot read the legacy article shard write pause; refusing remote access" >&2
    return 1
  fi
  case "$paused" in
    false) return 0 ;;
    true) ;;
    *) echo "::error::invalid legacy article shard write pause state; refusing remote access" >&2; return 1 ;;
  esac

  case "$remote" in
    file://*) local_remote="${remote#file://}" ;;
    /*) local_remote="$remote" ;;
    *) local_remote='' ;;
  esac
  if [ -n "$local_remote" ] && [ "$(git -C "$local_remote" rev-parse --is-bare-repository 2>/dev/null || true)" = true ]; then
    echo "::notice::legacy article shard write pause permits this local bare-repository fixture only" >&2
    return 0
  fi

  echo "::error::legacy GitHub article shard writes are paused until the Forgejo release publisher passes qualification" >&2
  return 1
}

shard_uses_editorial_server_auth() {
  local url owner path
  url="$(shard_https_push_url "$1")" || return 1
  owner="$(shard_article_shard_owner)" || return 1
  path="${url#https://github.com/}"
  [[ "${path%%/*}" == "$owner" ]] || return 1
  [[ "${path#*/}" =~ ^frontaliere-articoli(frontaliere|svizzera)-(it|en|de|fr)([.]git)?$ ]]
}

shard_use_editorial_https_credentials() {
  local index="${GIT_CONFIG_COUNT:-0}"
  EDITORIAL_CREDENTIAL_HELPER="$SHARD_GIT_HELPERS_DIR/editorial-shard-git-credential.mjs"
  export EDITORIAL_CREDENTIAL_HELPER GIT_TERMINAL_PROMPT=0
  export "GIT_CONFIG_KEY_$index=credential.helper" "GIT_CONFIG_VALUE_$index="
  index=$((index + 1))
  export "GIT_CONFIG_KEY_$index=credential.useHttpPath" "GIT_CONFIG_VALUE_$index=true"
  index=$((index + 1))
  export "GIT_CONFIG_KEY_$index=credential.helper"
  local helper='!f() { node "$EDITORIAL_CREDENTIAL_HELPER" "$1"; }; f'
  export "GIT_CONFIG_VALUE_$index=$helper"
  export GIT_CONFIG_COUNT="$((index + 1))"
}

shard_git_editorial_https() (
  shard_use_editorial_https_credentials
  git "$@"
)

# shard_push_token_for_repo <shard_repo>
# Selects the HTTPS fallback credential for the remote's canonical owner.
# SHARD_PUSH_PAT remains an explicit operator override. Every shard that falls
# back to an HTTPS token is owned by valerielinc-ops (the section/locale shards
# decided in section-shard-owners.json); the editorial articoli* shards never
# reach this function, they use the corpus PAT through
# shard_uses_editorial_server_auth / editorial-shard-git-credential.mjs.
shard_push_token_for_repo() {
  if [ -n "${SHARD_PUSH_PAT:-}" ]; then
    printf '%s' "$SHARD_PUSH_PAT"
    return 0
  fi
  printf '%s' "${GITHUB_PAT:-}"
}

# shard_git_read <shard_repo> <git arguments…>
# Run a git command that reads <shard_repo> the way a push reaches it: as given,
# then over HTTPS with the PAT, three rounds. A shard that can still be published
# with a revoked deploy key, or with SSH down, can be read as well. The first
# success over HTTPS is remembered (SHARD_READ_OVER_HTTPS): an unreachable port
# costs minutes per command. Lazy fetches of a partial clone follow the same way.
shard_git_read() {
  local repo="$1" url='' token='' try arg
  local -a https=()
  shift
  if ! shard_uses_editorial_server_auth "$repo"; then
    token="$(shard_push_token_for_repo "$repo")"
    if [ -n "$token" ]; then url="$(shard_https_push_url "$repo")" || url=''; fi
  fi
  for arg in "$@"; do
    if [ -n "$url" ] && [ "$arg" = "$repo" ]; then arg="$url"; fi
    https+=("$arg")
  done
  for try in 1 2 3; do
    if [ -z "$url" ] || [ "${SHARD_READ_OVER_HTTPS:-}" != 1 ]; then
      if git "$@"; then return 0; fi
    fi
    if [ -n "$url" ] && SHARD_PUSH_TOKEN="$token" GIT_TERMINAL_PROMPT=0 git \
        -c "url.$url.insteadOf=$repo" -c credential.helper= -c "credential.helper=$_SHARD_CRED_HELPER" "${https[@]}"; then
      SHARD_READ_OVER_HTTPS=1
      return 0
    fi
    if [ "$try" -lt 3 ]; then sleep "$(awk -v d="${SHARD_PUSH_RETRY_DELAY:-5}" -v n="$try" 'BEGIN { print d * n }')"; fi
  done
  return 1
}

# shard_push_error_is_auth <logfile>
# True when <logfile> holds a git-push failure that authentication/authorization
# caused — i.e. one that is NOT transient and that retrying the SAME credential
# can never fix. Incident 2026-07-30 (run 30522223432): `uri-it` burned 3
# retries + the orphan-flatten self-heal (6 pushes, 15s of sleeps) against
# "ERROR: Permission to <owner>/frontaliere-uri-it.git denied to
# deploy key" on EVERY deploy for 3 days. Retrying a read-only/wrong deploy key
# is pure waste; the useful move is to switch credential (shard_pat_push).
# Deliberately does NOT match git's generic "Please make sure you have the
# correct access rights and the repository exists." tail: git prints it for a
# plain unreachable/nonexistent remote too, so matching it would misclassify a
# transient outage as an auth failure and skip the retries that DO help there.
shard_push_error_is_auth() {
  grep -qEi 'denied to (deploy key|user)|permission denied \(publickey\)|permission to .+ denied|repository not found|403 forbidden' "$1"
}

# shard_push_error_is_remote_object_limit <logfile>
# True when GitHub has rejected the pack or one of its tree/blob objects for a
# permanent size limit. These strings are GitHub's stable rejection forms:
# the remote does not expose the tree limit as a machine-readable code, so the
# exact stderr wording is the evidence we can classify without guessing.
# One pattern for the classifier and for the remote line quoted in the error
# below: two copies would drift (AGENTS.md #6).
SHARD_REMOTE_OBJECT_LIMIT_PATTERN="non-blob object size limit exceeded|exceeds GitHub's file size limit|GH001: Large files detected|pack exceeds maximum allowed size"
shard_push_error_is_remote_object_limit() {
  grep -qEi "$SHARD_REMOTE_OBJECT_LIMIT_PATTERN" "$1"
}

# shard_push_error_is_transport <logfile>
# True when a push was interrupted by the network/remote transport rather than
# rejected by the credential. Keep this in one helper because both the SSH
# retry path and the PAT fallback need the same conservative classification.
shard_push_error_is_transport() {
  grep -qEi 'closed by remote host|unexpected disconnect|remote end hung up|early EOF|connection (reset|timed out|refused)|failed to connect|could not resolve host|network is unreachable|sideband packet|HTTP/2 stream [0-9]+ was not closed cleanly' "$1"
}

# shard_push_error_is_transient <logfile>
# True only for failures where repeating the same idempotent push can recover:
# transport interruptions and GitHub's transient HTTP 429/5xx responses. An
# unclassified or authorization failure stays fail-closed instead of consuming
# the retry budget on a credential that cannot succeed.
shard_push_error_is_transient() {
  shard_push_error_is_transport "$1" \
    || grep -qEi 'remote: (internal server error|service unavailable|bad gateway|gateway timeout|fatal error in commit_refs_rules)|returned error: (429|5[0-9][0-9])' "$1"
}

# shard_push_failure_reason <logfile>
# Classifies the last SSH push failure for the PAT fallback's warning. Keep
# this deliberately narrower than shard_push_error_is_auth: a generic git
# access-rights tail is not proof of an auth failure, and a transport error
# must never be reported as a broken deploy key (incident 2026-09-14).
shard_push_failure_reason() {
  local logfile="$1"
  if shard_push_error_is_remote_object_limit "$logfile"; then
    printf '%s' 'GitHub remote object/tree size limit'
  elif shard_push_error_is_auth "$logfile"; then
    printf '%s' 'deploy-key authentication/authorization failure'
  elif shard_push_error_is_transport "$logfile"; then
    printf '%s' 'transient SSH transport failure'
  else
    printf '%s' 'unclassified SSH push failure'
  fi
}

# Write one already-sanitized, single-line cause for report-shard-push-failure.
# Callers set this only for a shard in the runner temp directory; no token is
# ever interpolated into the value written here.
shard_record_push_failure_reason() {
  local reason="$1" file="${SHARD_PUSH_FAIL_REASON_FILE:-}"
  [ -n "$file" ] || return 0
  printf '%s\n' "$reason" > "$file" 2>/dev/null || true
}

# shard_report_largest_tree <git_dir> <commit-ish> <label>
# Reports the largest tree object reachable from the commit that is about to
# be published. GitHub does not print its remote tree limit, so the first
# threshold is an inferred 50 MiB advisory reference; the second is the
# smallest tree size that GitHub has actually rejected (run 37728960699).
# Both can be overridden for tests or an owner-approved platform change.
#
# The traversal intentionally asks Git only for tree names and then sends all
# OIDs through one cat-file batch. It never opens a blob, which is required for
# commit-tree plans built with `git write-tree --missing-ok`.
shard_report_largest_tree() {
  local dir="$1" commitish="$2" label="${3:-shard}"
  # 52428800 = 50 MiB, deduced from GitHub's behavior because GitHub does not
  # publish this tree-object limit; use it only for the percentage/warning.
  local tree_limit="${SHARD_REMOTE_TREE_LIMIT_BYTES:-52428800}"
  # 52462972 = smallest rejected tree observed in run 37728960699.
  local reject_limit="${SHARD_REMOTE_TREE_REJECT_BYTES:-52462972}"
  local work root_tree tree_records tree_oids tree_sizes largest largest_bytes largest_path pct

  case "$tree_limit" in ''|*[!0-9]*)
    echo "::error::$label: SHARD_REMOTE_TREE_LIMIT_BYTES must be a non-negative integer" >&2
    return 1
    ;;
  esac
  case "$reject_limit" in ''|*[!0-9]*)
    echo "::error::$label: SHARD_REMOTE_TREE_REJECT_BYTES must be a non-negative integer" >&2
    return 1
    ;;
  esac

  work="$(mktemp -d)" || return 1
  tree_records="$work/tree-records"
  tree_oids="$work/tree-oids"
  tree_sizes="$work/tree-sizes"
  if ! root_tree="$(git -C "$dir" rev-parse "$commitish^{tree}" 2>/dev/null)"; then
    echo "::error::$label: cannot resolve tree for $commitish" >&2
    rm -rf "$work"
    return 1
  fi
  if ! git -C "$dir" ls-tree -r -d "$commitish" > "$work/ls-tree" 2>/dev/null; then
    echo "::error::$label: cannot enumerate trees for $commitish" >&2
    rm -rf "$work"
    return 1
  fi
  {
    printf '%s\t%s\n' "$root_tree" .
    awk -F '\t' '{ split($1, fields, /[[:space:]]+/); if (fields[2] == "tree") print fields[3] "\t" $2 }' "$work/ls-tree"
  } > "$tree_records"
  cut -f1 "$tree_records" > "$tree_oids"
  if ! git -C "$dir" cat-file --batch-check < "$tree_oids" > "$tree_sizes"; then
    echo "::error::$label: cannot inspect tree object sizes for $commitish" >&2
    rm -rf "$work"
    return 1
  fi
  largest="$(awk -F '\t' '
    NR == FNR { paths[FNR] = $2; next }
    {
      split($0, fields, /[[:space:]]+/)
      if (fields[2] != "tree" || fields[3] !~ /^[0-9]+$/) next
      if (fields[3] + 0 > max) { max = fields[3] + 0; max_path = paths[FNR] }
    }
    END { if (max_path != "") printf "%s\t%s", max, max_path }
  ' "$tree_records" "$tree_sizes")"
  if [ -z "$largest" ]; then
    echo "::error::$label: no tree object size was returned for $commitish" >&2
    rm -rf "$work"
    return 1
  fi
  largest_bytes="${largest%%$'\t'*}"
  largest_path="${largest#*$'\t'}"
  pct="$(awk -v bytes="$largest_bytes" -v limit="$tree_limit" 'BEGIN {
    if (limit == 0) { printf "inf"; exit }
    printf "%.2f", bytes * 100 / limit
  }')"
  printf '%s: largest tree %s bytes at %s (%s%% of the remote tree limit)\n' \
    "$label" "$largest_bytes" "$largest_path" "$pct"
  rm -rf "$work"

  if [ "$largest_bytes" -ge "$reject_limit" ]; then
    local reason="GitHub remote object/tree size limit"
    shard_record_push_failure_reason "$reason"
    echo "::error::$label: GitHub remote tree/object size limit is permanent, not transient — refusing push before upload; largest tree $largest_bytes bytes at $largest_path (reject threshold $reject_limit bytes)" >&2
    return 3
  fi
  if awk -v bytes="$largest_bytes" -v limit="$tree_limit" 'BEGIN { exit !(limit > 0 && bytes * 100 >= limit * 90) }'; then
    echo "::warning::$label: largest tree $largest_bytes bytes at $largest_path is at or above 90% of the remote tree limit" >&2
  fi
  return 0
}

# shard_pat_push <push_dir> <shard_repo> <refspec> [label] [force] [reason] [expected_main_tip]
# Last-resort force-push over HTTPS authenticated with a PAT selected by
# shard_push_token_for_repo ($SHARD_PUSH_PAT override, then the owner-specific
# PAT hydrated from Firebase Remote Config by scripts/load-rc-env.mjs). Exists
# because a per-shard deploy key is a single point of failure with no
# operational safety net: there are 90+ of them, each one
# revocable/read-only/rotatable independently, and each one lives in a secret
# that can be silently shadowed (repo-level vs `shard-secrets-overflow`
# environment — see scripts/ci/check-shard-secret-shadowing.mjs). Returns 0 on
# success, 1 otherwise.
# [force] defaults to 1 (force-push, what every full-replace shard push does).
# Pass 0 from a caller whose whole concurrency model depends on a non-fast-
# forward being an ERROR rather than something to overwrite — that is
# push-article-shard-incremental.sh, where a rejected push means a concurrent
# full deploy moved the tip and the content has to be rebuilt on the new base.
# [reason] is the classified SSH failure, used only to make the recovery
# warning actionable without claiming that every PAT fallback means a broken
# deploy key.
shard_pat_push() {
  shard_refspec_has_source "${3:-}" "${4:-shard}" || return 1
  local dir="$1" repo="$2" refspec="$3" label="${4:-shard}" force="${5:-1}" reason="${6:-unclassified SSH push failure}"
  # A plain string, not an array: `"${arr[@]}"` on an EMPTY array aborts under
  # `set -u` in bash 3.2 (still the default /bin/bash on macOS, where the test
  # suite runs). Unquoted expansion of a fixed, space-free flag is safe here.
  local url out rc force_flag='' pat_delay pat_try
  pat_delay="$(shard_pat_retry_delay)"
  if [ "$force" = 1 ]; then force_flag='-f'; fi
  if [ -n "${7:-}" ]; then
    force_flag="$(shard_exact_main_lease_flag "$refspec" "$7")" || return 1
  fi
  local editorial_server_auth=0
  if shard_uses_editorial_server_auth "$repo"; then
    editorial_server_auth=1
  else
    SHARD_PUSH_TOKEN="$(shard_push_token_for_repo "$repo")"
    if [ -z "$SHARD_PUSH_TOKEN" ]; then
      echo "::warning::$label: no SHARD_PUSH_PAT/GITHUB_PAT in the environment — cannot fall back to an HTTPS token push"
      return 1
    fi
  fi
  if ! url="$(shard_https_push_url "$repo")"; then
    echo "::warning::$label: cannot derive an HTTPS URL from '$repo' — skipping the token-push fallback"
    return 1
  fi
  # Belt and braces: the RC-loaded PAT is NOT a GH Actions secret, so it is not
  # masked automatically. Register it, then scrub it from this push's output.
  if [ "$editorial_server_auth" = 0 ]; then
    echo "::add-mask::$SHARD_PUSH_TOKEN"
    export SHARD_PUSH_TOKEN
  fi
  if [ "$editorial_server_auth" = 1 ]; then
    echo "$label: publishing over authenticated HTTPS after $reason"
  else
    echo "$label: retrying over HTTPS with a PAT after $reason"
  fi
  for pat_try in 1 2 3; do
    out="$(mktemp)"
    # stderr (where git writes the whole push transcript) is captured for
    # scrubbing, then re-emitted on stderr — NOT folded into stdout, so this
    # function does not change which stream a caller reads the transcript from.
    # `|| rc=$?` for the same errexit reason as in shard_push_with_retry: this
    # runs under `set -e` whenever the caller chain is bare.
    rc=0
    # shellcheck disable=SC2086  # deliberate: empty $force_flag must vanish
    if [ "$editorial_server_auth" = 1 ]; then
      # shellcheck disable=SC2086
      shard_git_editorial_https -C "$dir" push $force_flag "$url" "$refspec" 2>"$out" || rc=$?
      cat "$out" >&2
    else
      # shellcheck disable=SC2086
      git -C "$dir" -c credential.helper= -c "credential.helper=$_SHARD_CRED_HELPER" \
        push $force_flag "$url" "$refspec" 2>"$out" || rc=$?
      sed "s|$SHARD_PUSH_TOKEN|***|g" "$out" >&2
    fi
    if [ "$rc" -eq 0 ]; then
      rm -f "$out"
      unset SHARD_PUSH_TOKEN
      case "$reason" in
        deploy-key*)
          echo "::warning::$label: pushed via the PAT fallback after $reason — fix or rotate the deploy key; the fallback is a safety net, not the intended path."
          ;;
        transient*)
          echo "::warning::$label: pushed via the PAT fallback after $reason — the deploy key is not classified as broken; investigate recurring transport failures."
          ;;
        *)
          echo "::warning::$label: pushed via the PAT fallback after $reason — inspect the SSH failure above; the deploy key is not automatically classified as broken."
          ;;
      esac
      return 0
    fi
    if [ "$pat_try" -lt 3 ] && shard_push_error_is_transient "$out"; then
      echo "::warning::$label PAT push attempt $pat_try/3 failed with a transient remote/transport error — retrying in ${pat_delay}s"
      rm -f "$out"
      sleep "$pat_delay"
      pat_delay="$(shard_pat_retry_delay_double "$pat_delay")"
      continue
    fi
    rm -f "$out"
    unset SHARD_PUSH_TOKEN
    echo "::warning::$label: PAT fallback push also failed (rc=$rc)"
    return 1
  done
  unset SHARD_PUSH_TOKEN
  return 1
}

# shard_refspec_has_source <refspec> [label]
# A refspec with an empty source side (":main") asks the remote to DELETE the
# branch. The pushers build "<commit>:main" from a commit id they have just
# computed, and they run without errexit: a failed `commit-tree` used to reach
# `git push -f`, and then the PAT fallback, as ":main". GitHub refuses to
# delete a default branch, which is the only reason that was harmless.
# Returns 0 when the refspec names a source, 1 (with an ::error::) otherwise.
shard_refspec_has_source() {
  local refspec="${1:-}" label="${2:-shard}"
  case "$refspec" in
    ''|:*|+:*)
      echo "::error::$label: refusing to push refspec '${refspec}' — its source is empty, which would delete the remote branch (the commit to push was never built)" >&2
      return 1
      ;;
  esac
  return 0
}

# Exact sends pin both sides of the main update, including the PAT lane.
# "absent" requests branch creation and rejects any existing main tip.
shard_exact_main_lease_flag() {
  local refspec="$1" expected="$2"
  [[ "$refspec" =~ ^[0-9a-f]{40}:refs/heads/main$ && ( "$expected" = absent || "$expected" =~ ^[0-9a-f]{40}$ ) ]] || {
    echo "::error::refusing an invalid exact main push lease" >&2
    return 1
  }
  if [ "$expected" = absent ]; then expected=''; fi
  printf '%s\n' "--force-with-lease=refs/heads/main:$expected"
}

# shard_push_with_retry <push_dir> <shard_repo> <refspec> [label] [expected_main_tip]
# Force-pushes <refspec> from <push_dir> to <shard_repo>, retrying up to 3
# attempts with exponential backoff (5s, 10s — $SHARD_PUSH_RETRY_DELAY seeds
# the first delay). An auth-class failure short-circuits the remaining SSH
# retries (see shard_push_error_is_auth). A remote object-size rejection is
# permanent: it returns 3 after the first attempt, without retrying or using
# the PAT fallback. Otherwise the last resort is shard_pat_push. Returns 0 on
# success, 1 if every credential failed, 3 for the permanent object limit.
# [label] is cosmetic only (prefixes the ::warning:: lines).
shard_push_with_retry() {
  shard_refspec_has_source "${3:-}" "${4:-shard}" || return 1
  local dir="$1" repo="$2" refspec="$3" label="${4:-shard}"
  local expected_tip="${5:-}" force_flag='-f'
  if [ -n "$expected_tip" ]; then
    force_flag="$(shard_exact_main_lease_flag "$refspec" "$expected_tip")" || return 1
  fi
  local delay="${SHARD_PUSH_RETRY_DELAY:-5}" try out rc fallback_reason='unclassified SSH push failure' remote_line
  out="$(mktemp)"
  for try in 1 2 3; do
    # Capture stderr to classify the failure, then put it back on stderr — see
    # the same note in shard_pat_push about not moving it to stdout.
    #
    # `|| rc=$?` is not decorative. The previous shape was `if git push; then`,
    # where the condition context suspended errexit for the push. A BARE failing
    # command does not get that, so under `set -e` it would abort the caller's
    # subshell on attempt 1 — no retries, no fallback, no return value to
    # inspect. Today every caller happens to be safe (the pushers call this from
    # an `if`; compact-article-shard-history.sh calls it bare but from a
    # `( set -e … ) || rc=$?` subshell, and a subshell inside an AND-OR list has
    # errexit suppressed throughout). That safety is one refactor away from
    # gone — dropping compact's `|| rc=$?` would give it push-section-shard.sh's
    # bare-subshell shape, where errexit IS live. The OR list makes this
    # call-context independent instead of accidentally fine.
    rc=0
    git -C "$dir" push "$force_flag" "$repo" "$refspec" 2>"$out" || rc=$?
    cat "$out" >&2
    if [ "$rc" -eq 0 ]; then
      rm -f "$out"
      return 0
    fi
    if [ -n "$expected_tip" ] && grep -Fq 'stale info' "$out"; then
      rm -f "$out"
      return 1
    fi
    if shard_push_error_is_remote_object_limit "$out"; then
      fallback_reason="$(shard_push_failure_reason "$out")"
      remote_line="$(grep -Ei "$SHARD_REMOTE_OBJECT_LIMIT_PATTERN" "$out" | head -n 1 || true)"
      echo "::error::$label: GitHub remote object/tree size limit is permanent, not transient — remote: ${remote_line:-object-size rejection}" >&2
      shard_record_push_failure_reason "$fallback_reason"
      rm -f "$out"
      return 3
    fi
    fallback_reason="$(shard_push_failure_reason "$out")"
    if shard_push_error_is_auth "$out"; then
      echo "::warning::$label: deploy-key auth failure (not transient) — skipping the remaining SSH retries and falling back to a token push"
      break
    fi
    if [ "$try" -lt 3 ]; then
      echo "::warning::$label push attempt $try/3 failed — retrying in ${delay}s"
      sleep "$delay"; delay=$(( delay * 2 ))
    fi
  done
  rm -f "$out"
  shard_pat_push "$dir" "$repo" "$refspec" "$label" 1 "$fallback_reason" "$expected_tip"
}

# shard_orphan_flatten_and_push <stage_dir> <shard_repo> <commit_message> [label] [expected_main_tip]
# Flattens <stage_dir> to a single fresh orphan commit and force-pushes it.
# ASSUMES <stage_dir>'s working tree ALREADY holds the exact desired final
# content — this function does not copy or build anything, it only resets
# `.git`, resets the `.shard-deploys` counter to 1 (a fresh flatten is
# deploy #1 since the last flatten), commits, and pushes with retry. Used
# both by push-section-shard.sh / push-locale-shard.sh's self-heal-flatten
# path (a failed incremental push retried as a full orphan push) and by
# compact-article-shard-history.sh's periodic history compaction — same
# mechanism, not a second implementation (AGENTS.md #6).
shard_orphan_flatten_and_push() {
  local dir="$1" repo="$2" msg="$3" label="${4:-shard}" expected_tip="${5:-}" refspec=main tree_rc
  rm -rf "${dir:?}/.git"
  shard_orphan_init "$dir"
  git -C "$dir" config user.email "valerielinc@gmail.com"
  git -C "$dir" config user.name "Valerie Linc"
  printf '%s' "1" > "$dir/.shard-deploys"
  git -C "$dir" add -A
  git -C "$dir" commit -qm "$msg"
  tree_rc=0
  shard_report_largest_tree "$dir" HEAD "$label" || tree_rc=$?
  [ "$tree_rc" -eq 0 ] || return "$tree_rc"
  if [ -n "$expected_tip" ]; then refspec="$(git -C "$dir" rev-parse HEAD):refs/heads/main"; fi
  shard_push_with_retry "$dir" "$repo" "$refspec" "$label" "$expected_tip"
}

# shard_history_needs_compaction <clone_dir> <cap>
# Issue #4881 defect B: push-section-shard.sh bounds `.git` growth via its
# `.shard-deploys` proxy counter, but push-article-shard-incremental.sh
# deliberately never increments it (see that script's header) — once a
# section's full-replace push stops running, the counter freezes and that
# cap check never fires again. This measures the ACTUAL commit count instead
# of relying on the frozen proxy: `git rev-list --count HEAD` is tree-graph
# only (same reasoning as shard_read_counter — never fetches blob content),
# so <clone_dir> only needs a `--filter=blob:none --no-checkout` clone.
#
# Prints the commit count at HEAD in <clone_dir> to stdout (or "0" if HEAD
# does not resolve). Return code:
#   0 — commit count >= <cap>: caller should flatten.
#   1 — commit count <  <cap>: below the threshold, no action needed.
#   2 — HEAD does not resolve (no commits yet on this clone/branch): nothing
#       to compact. Distinct from 1 so callers can treat an otherwise-live
#       shard with zero commits as the real error it is, not a quiet no-op.
#
# Caller note: `n=$(shard_history_needs_compaction ...)` under `set -e` MUST
# be guarded (e.g. `n="$(... )" || rc=$?`) — an unguarded plain assignment
# aborts the subshell on the very return codes (1, 2) this function uses to
# signal "no compaction needed" / "no commits yet", before the caller ever
# gets to inspect them. Exactly the same class of latent bug shard_read_counter
# and the shrink guard in push-section-shard.sh/push-locale-shard.sh fix
# elsewhere in this file — a plumbing helper whose non-zero return is a
# normal, expected outcome, not a hard failure.
shard_history_needs_compaction() {
  local dir="$1" cap="$2" n
  if ! git -C "$dir" rev-parse -q --verify HEAD >/dev/null 2>&1; then
    printf '%s' "0"
    return 2
  fi
  n="$(git -C "$dir" rev-list --count HEAD)"
  printf '%s' "$n"
  [ "$n" -ge "$cap" ]
}
