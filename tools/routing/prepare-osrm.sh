#!/usr/bin/env bash
# Reproducible OSRM data preparation for Lviv.
#
#   tools/routing/prepare-osrm.sh                 # car + foot, Geofabrik extract pinned below
#   OSRM_PROFILES=car tools/routing/prepare-osrm.sh
#   GEOFABRIK_FILE=ukraine-latest.osm.pbf tools/routing/prepare-osrm.sh   # newest data (not pinned)
#
# Steps: download the Geofabrik Ukraine extract -> clip to the Lviv bbox with osmium
# -> osrm-extract / osrm-partition / osrm-customize (MLD) for each profile.
# Output (gitignored): data/osrm/lviv.osm.pbf, data/osrm/<profile>/lviv.osrm*, data/osrm/MANIFEST.txt
# Then: docker compose --profile routing up -d osrm   (OSRM_PROFILE=foot for the foot graph)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA_DIR="${OSRM_DATA_DIR:-$ROOT/data/osrm}"
OSRM_IMAGE="${OSRM_IMAGE:-ghcr.io/project-osrm/osrm-backend:v6.0.0}"
GEOFABRIK_BASE="https://download.geofabrik.de/europe"
# Dated snapshot so every run uses the same map. Geofabrik keeps dated files only for a while;
# if it is gone, switch to a newer date and record it in the experiment log.
GEOFABRIK_FILE="${GEOFABRIK_FILE:-ukraine-261108.osm.pbf}"
# Lviv city + a margin for roads leading out of the city (minLon,minLat,maxLon,maxLat).
LVIV_BBOX="${LVIV_BBOX:-23.88,49.75,24.17,49.92}"
OSRM_PROFILES="${OSRM_PROFILES:-car foot}"

command -v docker >/dev/null || { echo "docker is required" >&2; exit 1; }
mkdir -p "$DATA_DIR"
cd "$DATA_DIR"

# 1. Download (skipped if already present and checksum matches).
if [[ ! -f "$GEOFABRIK_FILE" ]]; then
  echo "==> Downloading $GEOFABRIK_FILE"
  curl -fL --retry 3 -o "$GEOFABRIK_FILE.part" "$GEOFABRIK_BASE/$GEOFABRIK_FILE"
  mv "$GEOFABRIK_FILE.part" "$GEOFABRIK_FILE"
fi
if curl -fsL -o "$GEOFABRIK_FILE.md5" "$GEOFABRIK_BASE/$GEOFABRIK_FILE.md5"; then
  expected="$(awk '{print $1}' "$GEOFABRIK_FILE.md5")"
  actual="$( (md5sum "$GEOFABRIK_FILE" 2>/dev/null || md5 -r "$GEOFABRIK_FILE") | awk '{print $1}')"
  [[ "$expected" == "$actual" ]] || { echo "md5 mismatch for $GEOFABRIK_FILE" >&2; exit 1; }
  echo "==> md5 OK ($actual)"
fi

# 2. Clip to Lviv. Uses a local osmium if installed, otherwise Debian's osmium-tool in a container.
echo "==> Clipping to bbox $LVIV_BBOX"
if command -v osmium >/dev/null; then
  osmium extract --overwrite -b "$LVIV_BBOX" --strategy complete_ways -o lviv.osm.pbf "$GEOFABRIK_FILE"
else
  docker run --rm -v "$DATA_DIR:/data" -w /data debian:bookworm-slim bash -c \
    "apt-get update -qq >/dev/null && apt-get install -y -qq osmium-tool >/dev/null && \
     osmium extract --overwrite -b '$LVIV_BBOX' --strategy complete_ways -o lviv.osm.pbf '$GEOFABRIK_FILE'"
fi

# 3. OSRM preprocessing (MLD) per profile.
for profile in $OSRM_PROFILES; do
  echo "==> OSRM $profile"
  mkdir -p "$profile"
  cp lviv.osm.pbf "$profile/lviv.osm.pbf"
  docker run --rm -v "$DATA_DIR/$profile:/data" "$OSRM_IMAGE" osrm-extract -p "/opt/$profile.lua" /data/lviv.osm.pbf
  docker run --rm -v "$DATA_DIR/$profile:/data" "$OSRM_IMAGE" osrm-partition /data/lviv.osrm
  docker run --rm -v "$DATA_DIR/$profile:/data" "$OSRM_IMAGE" osrm-customize /data/lviv.osrm
  rm "$profile/lviv.osm.pbf"
done

lviv_md5="$( (md5sum lviv.osm.pbf 2>/dev/null || md5 -r lviv.osm.pbf) | awk '{print $1}')"
cat > MANIFEST.txt <<MANIFEST
source=$GEOFABRIK_BASE/$GEOFABRIK_FILE
source_md5=$(awk '{print $1}' "$GEOFABRIK_FILE.md5" 2>/dev/null || echo unknown)
bbox=$LVIV_BBOX
lviv_pbf_md5=$lviv_md5
osrm_image=$OSRM_IMAGE
profiles=$OSRM_PROFILES
prepared_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
MANIFEST
echo "==> Done. Manifest:"; cat MANIFEST.txt
echo "Start: docker compose --profile routing up -d osrm osrm-foot   (car :5100, foot :5101)"
