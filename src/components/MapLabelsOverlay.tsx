import { forwardRef, memo, useImperativeHandle, useRef } from 'react';
import type { CSSProperties } from 'react';
import { Flag, Shield, Waves } from 'lucide-react';
import { ALL_CITIES } from '../data/cities';
import { FACTIONS_1400 } from '../data/factions1400';
import { EARTH_LANDMARKS } from '../data/landmarks';
import type { ProjectedLabel } from '../engine/EarthScene';
import { CITY_TYPE_META } from '../types/city';
import type { EarthLandmark, ReconPin } from '../types/terrain';

export interface MapLabelsOverlayHandle {
  updatePositions: (
    landmarks: ProjectedLabel[],
    pins: ProjectedLabel[],
    cities?: ProjectedLabel[],
    factions?: ProjectedLabel[]
  ) => void;
}

interface MapLabelsOverlayProps {
  reconPins: ReconPin[];
  selectedCityId: string | null;
  highlightedFactionId: string | null;
  onSelectLandmark: (landmark: EarthLandmark) => void;
  onSelectPin: (pin: ReconPin) => void;
  onSelectCity: (cityId: string) => void;
}

interface LabelDomCache {
  vis: boolean;
  qx: number;
  qy: number;
  qop: number;
}

function applyProjectedBatch(
  items: ProjectedLabel[],
  nodes: Map<string, HTMLDivElement>,
  cache: Map<string, LabelDomCache>,
  seen: Set<string>
): void {
  seen.clear();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    seen.add(item.id);
    const el = nodes.get(item.id);
    if (!el) continue;

    let st = cache.get(item.id);
    if (!st) {
      st = {
        vis: el.style.visibility === 'visible',
        qx: -999999,
        qy: -999999,
        qop: -1,
      };
      cache.set(item.id, st);
    }

    if (!item.visible || item.opacity <= 0.01) {
      if (st.vis || el.style.visibility === 'visible') {
        st.vis = false;
        st.qop = 0;
        el.style.visibility = 'hidden';
        el.style.opacity = '0';
      }
      continue;
    }

    const qx = Math.round(item.x * 2);
    const qy = Math.round(item.y * 2);
    const qop = Math.round(item.opacity * 50);

    if (!st.vis) {
      st.vis = true;
      el.style.visibility = 'visible';
    }
    if (qx !== st.qx || qy !== st.qy) {
      st.qx = qx;
      st.qy = qy;
      el.style.transform = `translate3d(${(qx * 0.5).toFixed(1)}px, ${(qy * 0.5).toFixed(1)}px, 0)`;
    }
    if (qop !== st.qop) {
      st.qop = qop;
      el.style.opacity = (qop * 0.02).toFixed(2);
    }
  }

  nodes.forEach((el, id) => {
    if (seen.has(id)) return;
    const st = cache.get(id);
    const isVis = st ? st.vis : el.style.visibility === 'visible';
    if (isVis || el.style.visibility === 'visible') {
      if (st) {
        st.vis = false;
        st.qop = 0;
      } else {
        cache.set(id, { vis: false, qx: -999999, qy: -999999, qop: 0 });
      }
      el.style.visibility = 'hidden';
      el.style.opacity = '0';
    }
  });
}

const MapLabelsOverlayInner = forwardRef<
  MapLabelsOverlayHandle,
  MapLabelsOverlayProps
>(function MapLabelsOverlay(
  {
    reconPins,
    selectedCityId,
    highlightedFactionId,
    onSelectLandmark,
    onSelectPin,
    onSelectCity,
  },
  ref
) {
  const landmarkNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pinNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const cityNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const factionNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());

  const landmarkCacheRef = useRef<Map<string, LabelDomCache>>(new Map());
  const pinCacheRef = useRef<Map<string, LabelDomCache>>(new Map());
  const cityCacheRef = useRef<Map<string, LabelDomCache>>(new Map());
  const factionCacheRef = useRef<Map<string, LabelDomCache>>(new Map());
  const seenIdsRef = useRef<Set<string>>(new Set());

  useImperativeHandle(
    ref,
    () => ({
      updatePositions(
        landmarks: ProjectedLabel[],
        pins: ProjectedLabel[],
        cities: ProjectedLabel[] = [],
        factions: ProjectedLabel[] = []
      ) {
        applyProjectedBatch(
          landmarks,
          landmarkNodesRef.current,
          landmarkCacheRef.current,
          seenIdsRef.current
        );
        applyProjectedBatch(
          pins,
          pinNodesRef.current,
          pinCacheRef.current,
          seenIdsRef.current
        );
        applyProjectedBatch(
          cities,
          cityNodesRef.current,
          cityCacheRef.current,
          seenIdsRef.current
        );
        applyProjectedBatch(
          factions,
          factionNodesRef.current,
          factionCacheRef.current,
          seenIdsRef.current
        );
      },
    }),
    []
  );

  return (
    <div className="map-labels-layer" aria-hidden="false">
      {/* 1400 AD Cartographic Empire Titles (non-blocking pointer-events: none) */}
      {FACTIONS_1400.map((faction) => {
        const isHighlighted = highlightedFactionId === faction.id;
        return (
          <div
            key={faction.id}
            className="map-label-anchor"
            ref={(el) => {
              if (el) {
                factionNodesRef.current.set(faction.id, el);
              } else {
                factionNodesRef.current.delete(faction.id);
              }
            }}
          >
            <div
              className={`map-faction-title${isHighlighted ? ' highlighted' : ''}`}
              style={
                {
                  '--faction-glow': `${faction.colorHex}aa`,
                } as CSSProperties
              }
              aria-hidden="true"
            >
              <span>{faction.nameZh}</span>
              <span
                className="map-faction-underline"
                style={{
                  backgroundColor: faction.colorHex,
                  color: faction.colorHex,
                }}
              />
            </div>
          </div>
        );
      })}

      {/* Geographic Landmarks & Strategic Passes */}
      {EARTH_LANDMARKS.map((lm) => (
        <div
          key={lm.id}
          className="map-label-anchor"
          ref={(el) => {
            if (el) {
              landmarkNodesRef.current.set(lm.id, el);
            } else {
              landmarkNodesRef.current.delete(lm.id);
            }
          }}
        >
          <button
            type="button"
            className={`map-label-chip cat-${lm.category}`}
            title={
              lm.subtitle
                ? `${lm.nameZh} (${lm.nameEn}) — ${lm.subtitle}`
                : `${lm.nameZh} (${lm.nameEn})`
            }
            onClick={() => onSelectLandmark(lm)}
          >
            {lm.category === 'mountain' && (
              <span className="peak-tri" aria-hidden="true">
                ▲
              </span>
            )}
            {lm.category === 'pass' && (
              <span className="pass-diamond-icon" aria-hidden="true">
                <Shield size={10} strokeWidth={2.2} />
              </span>
            )}
            {lm.category === 'strait' && (
              <span className="pass-diamond-icon" aria-hidden="true">
                <Waves size={10} strokeWidth={2.2} />
              </span>
            )}
            <span>{lm.nameZh}</span>
          </button>
        </div>
      ))}

      {/* 1400 AD Historical 3D City Labels */}
      {ALL_CITIES.map((city) => {
        const meta = CITY_TYPE_META[city.type];
        const showModern =
          Boolean(city.modernNameZh) && city.modernNameZh !== city.nameZh;
        const isSelected = selectedCityId === city.id;

        return (
          <div
            key={city.id}
            className="map-label-anchor"
            ref={(el) => {
              if (el) {
                cityNodesRef.current.set(city.id, el);
              } else {
                cityNodesRef.current.delete(city.id);
              }
            }}
          >
            <button
              type="button"
              className={`map-label-chip cat-city tier-${city.tier}${
                isSelected ? ' selected' : ''
              }`}
              title={`${city.nameZh}${showModern ? ` (今${city.modernNameZh})` : ''} · ${meta.labelZh} · 1400年 ${city.faction1400Zh}`}
              onClick={() => onSelectCity(city.id)}
            >
              <span
                className="city-label-dot"
                style={{
                  backgroundColor: meta.color,
                  color: meta.color,
                }}
                aria-hidden="true"
              />
              <span>{city.nameZh}</span>
            </button>
          </div>
        );
      })}

      {/* User-Marked Recon Pass Beacons */}
      {reconPins.map((pin) => (
        <div
          key={pin.id}
          className="map-label-anchor"
          ref={(el) => {
            if (el) {
              pinNodesRef.current.set(pin.id, el);
            } else {
              pinNodesRef.current.delete(pin.id);
            }
          }}
        >
          <button
            type="button"
            className="map-label-chip cat-recon"
            title={`${pin.name} · 评级 ${pin.grade} · 海拔 ${Math.round(pin.elevationMeters)}m`}
            onClick={() => onSelectPin(pin)}
          >
            <Flag size={11} style={{ color: '#ffe399' }} />
            <span className="recon-label-grade">{pin.grade}</span>
            <span>{pin.name}</span>
          </button>
        </div>
      ))}
    </div>
  );
});

export const MapLabelsOverlay = memo(MapLabelsOverlayInner);
