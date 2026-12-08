import { forwardRef, useImperativeHandle, useRef } from 'react';
import { Flag, Shield, Waves } from 'lucide-react';
import { EARTH_LANDMARKS } from '../data/landmarks';
import type { ProjectedLabel } from '../engine/EarthScene';
import type { EarthLandmark, ReconPin } from '../types/terrain';

export interface MapLabelsOverlayHandle {
  updatePositions: (
    landmarks: ProjectedLabel[],
    pins: ProjectedLabel[]
  ) => void;
}

interface MapLabelsOverlayProps {
  reconPins: ReconPin[];
  onSelectLandmark: (landmark: EarthLandmark) => void;
  onSelectPin: (pin: ReconPin) => void;
}

export const MapLabelsOverlay = forwardRef<
  MapLabelsOverlayHandle,
  MapLabelsOverlayProps
>(function MapLabelsOverlay({ reconPins, onSelectLandmark, onSelectPin }, ref) {
  const landmarkNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pinNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const seenIdsRef = useRef<Set<string>>(new Set());

  useImperativeHandle(
    ref,
    () => ({
      updatePositions(landmarks: ProjectedLabel[], pins: ProjectedLabel[]) {
        const seen = seenIdsRef.current;

        // 1. Update Earth landmarks imperatively (0 React renders)
        seen.clear();
        for (let i = 0; i < landmarks.length; i++) {
          const item = landmarks[i];
          seen.add(item.id);
          const el = landmarkNodesRef.current.get(item.id);
          if (!el) continue;

          if (!item.visible || item.opacity <= 0.01) {
            if (el.style.display !== 'none') {
              el.style.display = 'none';
            }
            continue;
          }

          if (el.style.display !== 'block') {
            el.style.display = 'block';
          }
          el.style.transform = `translate3d(${item.x.toFixed(1)}px, ${item.y.toFixed(1)}px, 0)`;
          el.style.opacity = item.opacity.toFixed(3);
        }

        landmarkNodesRef.current.forEach((el, id) => {
          if (!seen.has(id) && el.style.display !== 'none') {
            el.style.display = 'none';
          }
        });

        // 2. Update user Recon Pass pins imperatively
        seen.clear();
        for (let i = 0; i < pins.length; i++) {
          const item = pins[i];
          seen.add(item.id);
          const el = pinNodesRef.current.get(item.id);
          if (!el) continue;

          if (!item.visible || item.opacity <= 0.01) {
            if (el.style.display !== 'none') {
              el.style.display = 'none';
            }
            continue;
          }

          if (el.style.display !== 'block') {
            el.style.display = 'block';
          }
          el.style.transform = `translate3d(${item.x.toFixed(1)}px, ${item.y.toFixed(1)}px, 0)`;
          el.style.opacity = item.opacity.toFixed(3);
        }

        pinNodesRef.current.forEach((el, id) => {
          if (!seen.has(id) && el.style.display !== 'none') {
            el.style.display = 'none';
          }
        });
      },
    }),
    []
  );

  return (
    <div className="map-labels-layer" aria-hidden="false">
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
