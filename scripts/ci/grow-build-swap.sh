#!/usr/bin/env bash
# grow-build-swap.sh — lo swapfile del build, in UN posto solo.
#
# Perche' esiste (#6134 → PR #6150 → review): il tetto V8 di `build:ci` e' a
# 14336 MB su runner da 15,99 GB, e regge solo se l'host ha capacita' di
# evizione (il grafo Vite/Rollup ~4 GB resta fermo per tutta la fase SSG e
# puo' vivere in swap). La PR #6150 aveva copiato lo step inline in 3 job di
# 2 workflow, lasciando SCOPERTI gli altri due workflow che lanciano
# `npm run build:ci` (post-build-matrix-test, matrix-equivalence-check) e
# duplicando 3 volte la coppia di literal «8G / 12288». Questo script e'
# l'unica sorgente dei numeri; i workflow lo chiamano dopo il Checkout.
#
# Fail-open DI PROPOSITO: se /mnt manca o e' pieno, qui esce 0 con un
# ::warning. Il fail-closed sta dal lato giusto — dentro il processo di
# build: il preflight di buildMemoryGuard (resolvePreflight) fa fallire in
# 5 secondi, con un errore nominato, qualunque build:ci parta col tetto
# alzato senza lo swap che questo script doveva creare. Cosi' un'immagine
# runner che cambia produce una diagnosi, non un warning che nessuno legge
# seguito da un OOM 40 minuti dopo.
#
# UN TOTALE, non una taglia fissa (W0-G, 2026-11-14). Lo script creava sempre
# +8 GB sopra lo swap gia' presente sull'immagine. Ma lo swap dell'immagine
# varia (ubuntu-latest sta migrando a 26.04): il 2026-11-14 il leg en della run
# 43520109946 e' partito con 8191 MB totali invece dei 11263 attesi, il
# preflight ha fermato il build, e per le altre immagini la somma poteva
# superare il necessario senza che nessuno lo vedesse. Ora l'obiettivo e' il
# TOTALE: si legge SwapTotal da /proc/meminfo e si crea soltanto la differenza
# fino a TARGET_TOTAL_GB. Lo stesso numero giustifica il preflight di
# buildMemoryGuard (PREFLIGHT_MIN_SWAP_MB = 10240 resta il pavimento: 2 GiB
# sotto il target, cosi' una immagine che arrotonda non lo fa scattare).
#
# SWAP PRE-SCRITTO sui runner con radice dm-snapshot (2026-12-17). GitHub serve
# `ubuntu-latest` anche da host EC2 (m8id.xlarge, kernel 7.0.0-1018-aws) la cui
# radice e' `/dev/mapper/cow-root`: un dm-snapshot persistente (origine EBS,
# COW su NVMe, chunk da 4 KiB). Gli host Azure hanno ext4 diretto. Dal
# 2026-12-06 le gambe `build-locale` con build reale su AWS hanno perso il
# runner («hosted runner lost communication with the server»): de 0/11 arrivate
# in fondo, it 1/6, fr 4/5, en 6/7; su Azure nessuna perdita. Causa misurata con
# una sonda su runner veri (run 50036760488 e 50041334779: heap 9,5 GB + swap):
# coi blocchi di uno swapfile creato da `fallocate`, che non sono mai stati
# scritti, ogni primo swap-out chiede al dm-snapshot una NUOVA eccezione (copia
# + scrittura sincrona dei metadati) mentre il kernel sta recuperando memoria, e
# le repliche AWS si fermano ai primi swap-out (9/9). Con lo swap PRE-SCRITTO
# (swapoff di tutto, dd di 12 GB, mkswap, swapon) sopravvivono anche con 4,9 GB
# di swap-out al minuto: le eccezioni nascono a memoria libera e dopo lo
# swap-out e' un semplice rimappaggio. Vale anche per lo swap da 3 GB gia'
# nell'immagine, che e' il primo a essere usato: su device-mapper si spegnono
# gli swap su FILE dell'immagine (partizioni e zram restano) e si crea UN solo
# swapfile da TARGET_TOTAL_GB scritto con dd, anche se l'immagine ne avrebbe
# gia' abbastanza. Se swapoff, dd, mkswap o swapon falliscono si riattiva lo
# swap che c'era, ::warning e uscita 0 (fail-open, vedi sopra). Altrove
# (Azure, ext4 diretto) il comportamento e' quello di prima.
# Criterio di revert: runner persi con `dm=cow-root` in `deploy-host/<lingua>/fs`
# NONOSTANTE lo swap pre-scritto (log: «pre-scrittura ... dm=...»).

set -euo pipefail

# L'UNICA costante: lo swap TOTALE che il build si aspetta (RAM esclusa).
TARGET_TOTAL_GB=12
# Margine di sicurezza sul filesystem oltre la taglia dello swapfile: /mnt
# ospita anche lo swapfile di default del runner e file temporanei del job.
MARGIN_MB=4096
# Sotto questa differenza non vale la pena di creare un altro swapfile.
MIN_ADD_MB=256
SWAPFILE="${GROW_SWAP_FILE:-/mnt/build-swapfile}"
MEMINFO="${GROW_SWAP_MEMINFO:-/proc/meminfo}"
# Per i test: GROW_SWAP_DM=1|0 forza la rilevazione di device-mapper.
DM_OVERRIDE="${GROW_SWAP_DM:-}"

swap_total_mb() {
  awk '/^SwapTotal:/ { printf "%d\n", $2 / 1024; found = 1 } END { if (!found) print 0 }' "$MEMINFO" 2>/dev/null || echo 0
}

current_mb="$(swap_total_mb)"
TARGET_MB=$(( TARGET_TOTAL_GB * 1024 ))
ADD_MB=$(( TARGET_MB - current_mb ))
REQUIRED_MB=$(( ADD_MB + MARGIN_MB ))

# Su device-mapper: swapoff dei file dell'immagine, UN swapfile da 12 GB scritto
# con dd (mai fallocate). Definita qui, chiamata dal ramo dm piu' sotto.
prewrite_dm_swap() {
  local dm_name dm_type dm_bytes removed_mb=0 size_mb need_mb free_mb t0 t1
  local -a off_names=() off_done=()
  while read -r dm_name dm_type dm_bytes; do
    [ "$dm_type" = "file" ] || continue
    off_names+=("$dm_name")
    removed_mb=$(( removed_mb + dm_bytes / 1048576 ))
  done < <(swapon --show=NAME,TYPE,SIZE --raw --bytes --noheadings 2>/dev/null || true)

  if [ ! -d "$MNT_DIR" ]; then
    echo "::warning::[grow-build-swap] ${MNT_DIR} assente: swap pre-scritto non creato, totale ${current_mb} MB su ${TARGET_MB} MB (il preflight di buildMemoryGuard fermera' il build se il tetto V8 lo richiede)"
    return 0
  fi
  size_mb="$TARGET_MB"
  need_mb=$(( size_mb + MARGIN_MB ))
  free_mb=$(df -Pm "$MNT_DIR" | awk 'NR==2{print $4}')
  if [ -z "${free_mb}" ] || [ "${free_mb}" -le "${need_mb}" ]; then
    echo "::warning::[grow-build-swap] ${MNT_DIR} ha ${free_mb:-?} MB liberi (< ${need_mb}): swap pre-scritto non creato, resta lo swap dell'immagine (${current_mb} MB su ${TARGET_MB} MB)"
    return 0
  fi

  restore_swaps() {
    local n
    for n in "${off_done[@]:-}"; do
      [ -n "$n" ] || continue
      sudo swapon "$n" || echo "::warning::[grow-build-swap] swapon di ${n} non riuscito: swap dell'immagine non ripristinato"
    done
  }

  echo "[grow-build-swap] radice su device-mapper (${fs_source:-?}): swap dell'immagine su file spento, ${size_mb} MB scritti con dd in ${SWAPFILE}"
  local n
  for n in "${off_names[@]:-}"; do
    [ -n "$n" ] || continue
    if sudo swapoff "$n"; then
      off_done+=("$n")
    else
      echo "::warning::[grow-build-swap] swapoff di ${n} non riuscito: swap pre-scritto non creato, ripristino lo swap dell'immagine (totale ${current_mb} MB su ${TARGET_MB} MB)"
      restore_swaps
      return 0
    fi
  done

  t0="$(date +%s)"
  if ! sudo dd if=/dev/zero of="$SWAPFILE" bs=4M count=$(( size_mb / 4 )) conv=fsync; then
    echo "::warning::[grow-build-swap] dd di ${size_mb} MB su ${SWAPFILE} non riuscito: ripristino lo swap dell'immagine (totale ${current_mb} MB su ${TARGET_MB} MB)"
    sudo rm -f "$SWAPFILE" || true
    restore_swaps
    return 0
  fi
  t1="$(date +%s)"
  if ! { sudo chmod 600 "$SWAPFILE" && sudo mkswap "$SWAPFILE" && sudo swapon "$SWAPFILE"; }; then
    echo "::warning::[grow-build-swap] mkswap/swapon di ${SWAPFILE} non riusciti: ripristino lo swap dell'immagine (totale ${current_mb} MB su ${TARGET_MB} MB)"
    sudo swapoff "$SWAPFILE" 2>/dev/null || true
    sudo rm -f "$SWAPFILE" || true
    restore_swaps
    return 0
  fi
  final_mb="$(swap_total_mb)"
  echo "[grow-build-swap] pre-scrittura ${size_mb} MB in $(( t1 - t0 )) s su ${SWAPFILE} (dm=${fs_source}): spenti ${#off_done[@]} swap su file (${removed_mb} MB), swap totale ${current_mb} -> ${final_mb} MB"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    echo "Swap pre-scritto del runner (dm=${fs_source}): ${size_mb} MB in $(( t1 - t0 )) s" >> "$GITHUB_STEP_SUMMARY"
  fi
  swapon --show || true
  free -m || true
}

if [ "${GROW_SWAP_PLAN_ONLY:-0}" = "1" ]; then
  # Sola lettura: serve al test, che passa un /proc/meminfo finto.
  echo "plan: current_mb=${current_mb} target_mb=${TARGET_MB} add_mb=$(( ADD_MB > 0 ? ADD_MB : 0 ))"
  exit 0
fi

if swapon --show=NAME --noheadings 2>/dev/null | grep -qx "$SWAPFILE"; then
  echo "[grow-build-swap] ${SWAPFILE} gia' attivo — swap totale ${current_mb} MB, no-op"
  exit 0
fi

MNT_DIR="$(dirname "$SWAPFILE")"

# Rilevazione: il filesystem che ospita lo swapfile e' su device-mapper?
fs_source=""
if [ -n "$DM_OVERRIDE" ]; then
  [ "$DM_OVERRIDE" = "1" ] && fs_source="/dev/mapper/test"
else
  fs_source="$(findmnt -no SOURCE -T "$MNT_DIR" 2>/dev/null || true)"
fi
on_dm=0
case "$fs_source" in
  /dev/mapper/*|/dev/dm-*) on_dm=1 ;;
esac

if [ "$on_dm" = "1" ]; then
  prewrite_dm_swap
  exit 0
fi

if [ "$ADD_MB" -lt "$MIN_ADD_MB" ]; then
  echo "[grow-build-swap] swap totale ${current_mb} MB >= obiettivo ${TARGET_MB} MB — nulla da aggiungere"
  free -m || true
  exit 0
fi

if [ ! -d "$MNT_DIR" ]; then
  echo "::warning::[grow-build-swap] ${MNT_DIR} assente: swap extra non creato, totale ${current_mb} MB su ${TARGET_MB} MB (il preflight di buildMemoryGuard fermera' il build se il tetto V8 lo richiede)"
  exit 0
fi

free_mb=$(df -Pm "$MNT_DIR" | awk 'NR==2{print $4}')
if [ -z "${free_mb}" ] || [ "${free_mb}" -le "${REQUIRED_MB}" ]; then
  echo "::warning::[grow-build-swap] ${MNT_DIR} ha ${free_mb:-?} MB liberi (< ${REQUIRED_MB}): swap extra non creato, totale ${current_mb} MB su ${TARGET_MB} MB (il preflight di buildMemoryGuard fermera' il build se il tetto V8 lo richiede)"
  exit 0
fi

sudo fallocate -l "${ADD_MB}M" "$SWAPFILE" || sudo dd if=/dev/zero of="$SWAPFILE" bs=1M count="$ADD_MB"
sudo chmod 600 "$SWAPFILE"
sudo mkswap "$SWAPFILE"
sudo swapon "$SWAPFILE"
final_mb="$(swap_total_mb)"
echo "[grow-build-swap] +${ADD_MB} MB su ${SWAPFILE}: swap totale ${current_mb} -> ${final_mb} MB (obiettivo ${TARGET_MB} MB)"
if [ "$final_mb" -lt "$TARGET_MB" ]; then
  echo "::warning::[grow-build-swap] swap totale ${final_mb} MB < obiettivo ${TARGET_MB} MB dopo swapon"
fi
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  echo "Swap totale del runner: ${final_mb} MB (obiettivo ${TARGET_MB} MB)" >> "$GITHUB_STEP_SUMMARY"
fi
swapon --show || true
free -m
