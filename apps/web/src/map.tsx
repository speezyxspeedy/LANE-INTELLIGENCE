import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Compass, Crosshair, Layers3, Minus, Plus } from 'lucide-react';
import { distance, type Point, type TrafficSpeedCategory } from '@lane/core';
import { nagpur } from '@lane/simulator/scenarios/nagpur';
import type { CommunityReportView, Geometry, ZoneView } from './api';
import type { Fix } from './location';
import { browserQuota } from './quota';

const browserKey = (import.meta.env.VITE_GOOGLE_MAPS_BROWSER_KEY as string | undefined)?.trim();
export const googleMapConfigured = Boolean(browserKey);
let googlePromise: Promise<typeof google.maps> | undefined;

export function mapsApi() {
  if (!browserKey) return Promise.reject(new Error('Google Maps requires a configured browser key.'));
  if (!googlePromise) {
    if (!browserQuota.tryConsume('maps_js')) {
      return Promise.reject(new Error(`Daily Google Maps JS quota (${browserQuota.limit}/day) reached.`));
    }
    googlePromise = new Promise((resolve, reject) => {
      const callback = '__laneGoogleReady';
      const callbacks = window as unknown as Record<string, () => void>;
      const script = document.createElement('script');
      const fail = (error: Error, permanent = false) => {
        clearTimeout(timeout);
        if (!permanent) googlePromise = undefined;
        reject(error);
      };
      callbacks[callback] = () => { delete callbacks[callback]; clearTimeout(timeout); resolve(google.maps); };
      callbacks.gm_authFailure = () => {
        fail(new Error('Google Maps rejected the browser key.'), true);
        window.dispatchEvent(new Event('lane-map-auth-failure'));
      };
      const timeout = window.setTimeout(() => fail(new Error('Google Maps did not respond.')), 15_000);
      script.src = 'https://maps.googleapis.com/maps/api/js?loading=async&v=weekly&libraries=places&key=' + encodeURIComponent(browserKey) + '&callback=' + callback;
      script.async = true;
      script.onerror = () => fail(new Error('Google Maps could not load.'));
      document.head.append(script);
    });
  }
  return googlePromise;
}

type Props = {
  zones: ZoneView[];
  communityReports?: CommunityReportView[];
  origin?: Point;
  destination?: Point;
  parked?: Point;
  selected?: string;
  paths?: Geometry[];
  selecting?: boolean;
  onPick?: (point: Point) => void;
  onZone?: (id: string) => void;
  compact?: boolean;
  fix?: Fix;
  follow?: boolean;
  dark?: boolean;
  googleDestination?: boolean;
  showTrafficDefault?: boolean;
  onExplore?: () => void;
  onFollow?: () => void;
};

const palette = { green: '#278558', amber: '#ce8c24', red: '#c4554b', gray: '#727e86' };
const trafficColors: Record<TrafficSpeedCategory, string> = {
  NORMAL: '#278558',
  SLOW: '#ce8c24',
  TRAFFIC_JAM: '#c4554b',
  UNKNOWN: '#727e86',
};

const cleanLightStyles: google.maps.MapTypeStyle[] = [
  { featureType: 'poi', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.business', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.medical', elementType: 'labels', stylers: [{ visibility: 'off' }] },
];

const cleanDarkStyles: google.maps.MapTypeStyle[] = [
  ...cleanLightStyles,
  { elementType: 'geometry', stylers: [{ color: '#233435' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#cddad2' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#243738' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#526561' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#182c40' }] },
];

export function zoneState(zone: ZoneView) {
  const free = zone.zone.capacity - zone.occupied;
  return !zone.zone.approved || zone.evidenceScore.stale ? 'gray' : !zone.safety.allowed || free <= 0 ? 'red'
    : free <= 3 || zone.evidenceScore.score < 0.55 ? 'amber' : 'green';
}

const position = (p: Point): L.LatLngTuple => [p.lat, p.lng];

function createDomOverlay(
  map: google.maps.Map,
  point: Point,
  element: HTMLElement,
  anchorY = 33,
) {
  class DomPin extends google.maps.OverlayView {
    onAdd() {
      this.getPanes()?.overlayMouseTarget.appendChild(element);
    }
    draw() {
      const projection = this.getProjection();
      if (!projection) return;
      const xy = projection.fromLatLngToDivPixel(new google.maps.LatLng(point.lat, point.lng));
      if (!xy) return;
      element.style.position = 'absolute';
      element.style.left = xy.x + 'px';
      element.style.top = xy.y + 'px';
      element.style.transform = `translate(-50%, -${anchorY}px)`;
    }
    onRemove() {
      element.remove();
    }
  }
  const overlay = new DomPin();
  overlay.setMap(map);
  return overlay;
}

function clusterZones(zones: ZoneView[], zoom: number) {
  if (zoom > 13 || zones.length < 4) return { clusters: [] as { center: Point; items: ZoneView[] }[], singles: zones };
  const thresholdMeters = zoom <= 11 ? 1500 : zoom === 12 ? 900 : 450;
  const visited = new Set<string>();
  const clusters: { center: Point; items: ZoneView[] }[] = [];
  const singles: ZoneView[] = [];

  for (const zone of zones) {
    if (visited.has(zone.id)) continue;
    visited.add(zone.id);
    const group = [zone];
    for (const candidate of zones) {
      if (!visited.has(candidate.id) && distance(zone.zone.center, candidate.zone.center) <= thresholdMeters) {
        visited.add(candidate.id);
        group.push(candidate);
      }
    }
    if (group.length > 1) {
      clusters.push({
        center: {
          lat: group.reduce((s, z) => s + z.zone.center.lat, 0) / group.length,
          lng: group.reduce((s, z) => s + z.zone.center.lng, 0) / group.length,
        },
        items: group,
      });
    } else {
      singles.push(zone);
    }
  }
  return { clusters, singles };
}

function routeSegments(geometry: Geometry) {
  if (!geometry.intervals?.length || geometry.path.length < 2) {
    return [{ points: geometry.path, color: geometry.isFallback ? '#727e86' : '#3477bc', dashed: Boolean(geometry.isFallback) }];
  }
  const segments: { points: Point[]; color: string; dashed: boolean }[] = [];
  let cursor = 0;
  for (const interval of geometry.intervals) {
    const start = Math.max(0, Math.min(geometry.path.length - 1, interval.startIndex));
    const end = Math.max(start, Math.min(geometry.path.length - 1, interval.endIndex));
    if (start > cursor) {
      segments.push({ points: geometry.path.slice(cursor, start + 1), color: trafficColors.UNKNOWN, dashed: false });
    }
    if (end > start) {
      segments.push({ points: geometry.path.slice(start, end + 1), color: trafficColors[interval.speed], dashed: interval.speed === 'UNKNOWN' });
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < geometry.path.length - 1) {
    segments.push({ points: geometry.path.slice(cursor), color: trafficColors.UNKNOWN, dashed: false });
  }
  return segments;
}

export function CityMap(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const leaflet = useRef<L.Map | null>(null);
  const overlay = useRef<L.LayerGroup | null>(null);
  const positionOverlay = useRef<L.LayerGroup | null>(null);
  const leafletFix = useRef<{ dot: L.CircleMarker; ring: L.Circle; arrow?: L.Marker } | null>(null);
  const gmap = useRef<google.maps.Map | null>(null);
  const googleFix = useRef<{ marker: google.maps.Marker; circle: google.maps.Circle } | null>(null);
  const traffic = useRef<google.maps.TrafficLayer | null>(null);
  const latest = useRef(props);
  const [ready, setReady] = useState<'leaflet' | 'google'>();
  const [zoomLevel, setZoomLevel] = useState(15);
  const [showTraffic, setShowTraffic] = useState(Boolean(props.showTrafficDefault));
  const [mapNote, setMapNote] = useState('');
  latest.current = props;

  useEffect(() => {
    let alive = true;
    const element = container.current!;
    let resize: ResizeObserver | undefined;
    let googleClick: google.maps.MapsEventListener | undefined;
    let googleDrag: google.maps.MapsEventListener | undefined;
    let googleZoom: google.maps.MapsEventListener | undefined;

    const fallback = () => {
      if (!alive || leaflet.current) return;
      googleClick?.remove(); googleDrag?.remove(); googleZoom?.remove();
      traffic.current?.setMap(null);
      googleFix.current?.marker.setMap(null);
      googleFix.current?.circle.setMap(null);
      googleFix.current = null;
      gmap.current = null;
      element.replaceChildren();
      const map = L.map(element, { zoomControl: false, scrollWheelZoom: false, attributionControl: true }).setView(position(nagpur), 15);
      leaflet.current = map;
      overlay.current = L.layerGroup().addTo(map);
      positionOverlay.current = L.layerGroup().addTo(map);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).on('tileload', () => setMapNote('')).on('tileerror', () => setMapNote('Map tiles are unavailable right now.')).addTo(map);
      map.on('click', event => latest.current.onPick?.(event.latlng));
      map.on('dragstart', () => latest.current.onExplore?.());
      map.on('zoomend', () => setZoomLevel(map.getZoom()));
      resize = new ResizeObserver(() => map.invalidateSize({ pan: false }));
      resize.observe(element);
      setReady('leaflet');
    };

    const onAuthFail = () => fallback();
    window.addEventListener('lane-map-auth-failure', onAuthFail);
    if (browserKey) {
      mapsApi().then(maps => {
        if (!alive || leaflet.current) return;
        const map = new maps.Map(element, {
          center: nagpur,
          zoom: 15,
          disableDefaultUI: true,
          clickableIcons: false,
          gestureHandling: 'cooperative',
          keyboardShortcuts: true,
          styles: latest.current.dark ? cleanDarkStyles : cleanLightStyles,
        });
        gmap.current = map;
        try {
          traffic.current = new maps.TrafficLayer();
        } catch {
          traffic.current = null;
        }
        googleClick = map.addListener('click', (event: google.maps.MapMouseEvent) => {
          if (event.latLng) latest.current.onPick?.(event.latLng.toJSON());
        });
        googleDrag = map.addListener('dragstart', () => latest.current.onExplore?.());
        googleZoom = map.addListener('zoom_changed', () => setZoomLevel(map.getZoom() ?? 15));
        setReady('google');
      }).catch(fallback);
    } else fallback();

    return () => {
      alive = false;
      resize?.disconnect();
      leafletFix.current = null;
      leaflet.current?.remove();
      leaflet.current = null;
      overlay.current = null;
      positionOverlay.current = null;
      window.removeEventListener('lane-map-auth-failure', onAuthFail);
      googleClick?.remove(); googleDrag?.remove(); googleZoom?.remove();
      traffic.current?.setMap(null);
      googleFix.current?.marker.setMap(null);
      googleFix.current?.circle.setMap(null);
      googleFix.current = null;
      gmap.current = null;
    };
  }, []);

  useEffect(() => {
    try {
      traffic.current?.setMap(showTraffic ? gmap.current : null);
    } catch {
      setMapNote('Live traffic view is unavailable right now.');
    }
  }, [showTraffic, ready]);

  useEffect(() => {
    const group = overlay.current;
    const map = gmap.current;
    const items: { setMap: (map: null) => void }[] = [];
    group?.clearLayers();

    const { clusters, singles } = clusterZones(props.zones, zoomLevel);

    for (const cluster of clusters) {
      const totalFree = cluster.items.reduce((sum, z) => sum + Math.max(0, z.zone.capacity - z.occupied), 0);
      if (group) {
        const marker = L.marker(position(cluster.center), {
          title: `${cluster.items.length} parking zones (${totalFree} spaces)`,
          icon: L.divIcon({
            className: 'parking-cluster',
            html: `<span>P×${cluster.items.length}<small>${totalFree}</small></span>`,
            iconSize: [44, 34],
            iconAnchor: [22, 17],
          }),
        });
        marker.on('click', () => {
          leaflet.current?.setView(position(cluster.center), Math.min(16, zoomLevel + 2), { animate: true });
        }).addTo(group);
      }
      if (map) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'parking-cluster';
        btn.title = `${cluster.items.length} parking zones (${totalFree} spaces)`;
        btn.innerHTML = `<span>P×${cluster.items.length}<small>${totalFree}</small></span>`;
        btn.onclick = event => {
          event.stopPropagation();
          map.panTo(cluster.center);
          map.setZoom(Math.min(16, (map.getZoom() ?? 13) + 2));
        };
        items.push(createDomOverlay(map, cluster.center, btn, 17));
      }
    }

    for (const record of singles) {
      const zone = record.zone;
      const state = zoneState(record);
      const color = palette[state];
      const free = Math.max(0, zone.capacity - record.occupied);
      const reservable = Boolean(record.inventory?.enabled);
      const label = state === 'gray' ? 'P' : reservable ? `P${free}` : String(free);

      if (group) {
        L.polygon(zone.polygon.map(position), {
          color,
          weight: props.selected === zone.id ? 2.5 : 1,
          fillOpacity: 0.14,
          interactive: false,
        }).addTo(group);
        const marker = L.marker(position(zone.center), {
          title: zone.name,
          icon: L.divIcon({
            className: 'parking-icon' + (props.selected === zone.id ? ' selected' : '') + (reservable ? ' reservable' : ''),
            html: '<span style="--marker:' + color + '">' + label + '</span>',
            iconSize: [34, 36],
            iconAnchor: [17, 33],
          }),
        });
        marker.on('click', () => latest.current.onZone?.(zone.id)).addTo(group);
        const tooltip = document.createElement('span');
        tooltip.textContent = zone.name + (reservable ? ' · Reservable' : '');
        marker.bindTooltip(tooltip, { direction: 'top', offset: [0, -29] });
      }
      if (map) {
        items.push(new google.maps.Polygon({
          map,
          paths: zone.polygon,
          strokeColor: color,
          fillColor: color,
          strokeWeight: props.selected === zone.id ? 3 : 1,
          fillOpacity: 0.15,
          clickable: false,
        }));
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'parking-icon' + (props.selected === zone.id ? ' selected' : '') + (reservable ? ' reservable' : '');
        btn.title = zone.name;
        btn.setAttribute('aria-label', `${label} · ${zone.name}`);
        btn.innerHTML = `<span style="--marker:${color}">${label}</span>`;
        btn.onclick = event => {
          event.stopPropagation();
          latest.current.onZone?.(zone.id);
        };
        items.push(createDomOverlay(map, zone.center, btn, 33));
      }
    }

    for (const report of props.communityReports ?? []) {
      const title = (report.suggestedName || 'Community suggested parking') + ' (Unverified)';
      if (group) {
        L.marker(position(report.point), {
          title,
          icon: L.divIcon({
            className: 'parking-icon community-unverified',
            html: '<span style="--marker:#727e86">P?</span>',
            iconSize: [30, 32],
            iconAnchor: [15, 29],
          }),
        }).bindTooltip(title, { direction: 'top', offset: [0, -24] }).addTo(group);
      }
      if (map) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'parking-icon community-unverified';
        el.title = title;
        el.innerHTML = '<span style="--marker:#727e86">P?</span>';
        items.push(createDomOverlay(map, report.point, el, 29));
      }
    }

    const pin = (point: Point | undefined, color: string, title: string) => {
      if (!point) return;
      if (group) L.circleMarker(position(point), { radius: 8, color: '#fff', weight: 3, fillColor: color, fillOpacity: 1 }).addTo(group).bindTooltip(title);
      if (map) {
        items.push(new google.maps.Marker({
          map,
          position: point,
          title,
          icon: { path: google.maps.SymbolPath.CIRCLE, scale: 8, fillColor: color, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 },
        }));
      }
    };
    pin(props.origin, '#2e73c7', 'Origin');
    if (map || !props.googleDestination) pin(props.destination, '#182b37', 'Destination');
    pin(props.parked, '#7f51bd', 'Saved car');

    props.paths?.forEach((path, index) => {
      if (!path.path.length) return;
      const segments = index > 0
        ? [{ points: path.path, color: '#278558', dashed: true }]
        : routeSegments(path);

      for (const seg of segments) {
        if (seg.points.length < 2) continue;
        if (group && path.provider !== 'google') {
          L.polyline(seg.points.map(position), {
            color: seg.color,
            weight: 5,
            opacity: 0.92,
            dashArray: seg.dashed || path.provider === 'sandbox' ? '6,8' : undefined,
          }).addTo(group);
        }
        if (map) {
          items.push(new google.maps.Polyline({
            map,
            path: seg.points,
            strokeColor: seg.color,
            strokeOpacity: seg.dashed ? 0.75 : 0.95,
            strokeWeight: 6,
          }));
        }
      }
    });

    return () => items.forEach(item => item.setMap(null));
  }, [props.zones, props.communityReports, props.origin, props.destination, props.parked, props.selected, props.paths, props.googleDestination, zoomLevel, ready]);

  useEffect(() => {
    const layer = positionOverlay.current;
    const map = gmap.current;
    const fix = props.fix;
    if (!fix) {
      layer?.clearLayers();
      leafletFix.current = null;
      if (googleFix.current) {
        googleFix.current.marker.setMap(null);
        googleFix.current.circle.setMap(null);
        googleFix.current = null;
      }
      return;
    }

    if (layer) {
      if (!leafletFix.current) {
        const ring = L.circle(position(fix), { radius: fix.accuracy, color: '#397dcb', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(layer);
        const dot = L.circleMarker(position(fix), { radius: 7, fillColor: '#2e73c7', color: '#fff', weight: 2, fillOpacity: 1 }).addTo(layer);
        leafletFix.current = { dot, ring };
      } else {
        leafletFix.current.ring.setLatLng(position(fix)).setRadius(fix.accuracy);
        leafletFix.current.dot.setLatLng(position(fix));
      }
      if (fix.heading !== null && Number.isFinite(fix.heading)) {
        const icon = L.divIcon({
          className: 'gps-heading',
          html: '<span style="transform:rotate(' + fix.heading + 'deg)">↑</span>',
          iconSize: [20, 20],
          iconAnchor: [10, 10],
        });
        if (!leafletFix.current.arrow) {
          leafletFix.current.arrow = L.marker(position(fix), { interactive: false, icon }).addTo(layer);
        } else {
          leafletFix.current.arrow.setLatLng(position(fix)).setIcon(icon);
        }
      } else if (leafletFix.current.arrow) {
        layer.removeLayer(leafletFix.current.arrow);
        leafletFix.current.arrow = undefined;
      }
    }

    if (map) {
      const icon: google.maps.Symbol = {
        path: fix.heading !== null ? google.maps.SymbolPath.FORWARD_CLOSED_ARROW : google.maps.SymbolPath.CIRCLE,
        rotation: fix.heading ?? 0,
        scale: fix.heading !== null ? 5 : 8,
        strokeWeight: 2,
        strokeColor: '#fff',
        fillColor: '#2e73c7',
        fillOpacity: 1,
      };
      if (!googleFix.current) {
        const circle = new google.maps.Circle({ map, center: fix, radius: fix.accuracy, strokeColor: '#397dcb', fillColor: '#397dcb', fillOpacity: 0.12 });
        const marker = new google.maps.Marker({ map, position: fix, title: 'Current location', icon });
        googleFix.current = { marker, circle };
      } else {
        googleFix.current.circle.setCenter(fix);
        googleFix.current.circle.setRadius(fix.accuracy);
        googleFix.current.marker.setPosition(fix);
        googleFix.current.marker.setIcon(icon);
      }
    }

    if (props.follow) {
      leaflet.current?.panTo(position(fix), { animate: true, duration: 0.35 });
      map?.panTo(fix);
    }
  }, [props.fix, props.follow, ready]);

  useEffect(() => {
    const path = props.paths?.filter(item => ready === 'google' || item.provider !== 'google').flatMap(item => item.path) ?? [];
    if (path.length < 2) return;
    leaflet.current?.fitBounds(path.map(position), { padding: [45, 45], maxZoom: 17 });
    if (gmap.current) {
      const bounds = new google.maps.LatLngBounds();
      for (const point of path) bounds.extend(point);
      gmap.current.fitBounds(bounds, 56);
    }
  }, [props.paths, ready]);

  useEffect(() => {
    gmap.current?.setOptions({ styles: props.dark ? cleanDarkStyles : cleanLightStyles });
  }, [props.dark, ready]);

  function zoom(change: number) {
    leaflet.current?.setZoom(leaflet.current.getZoom() + change);
    if (gmap.current) gmap.current.setZoom((gmap.current.getZoom() ?? 15) + change);
  }
  function recenter() {
    const target = props.fix ?? props.origin ?? props.destination ?? nagpur;
    props.onFollow?.();
    leaflet.current?.panTo(position(target));
    gmap.current?.panTo(target);
  }

  return <section className={'map-shell' + (props.compact ? ' compact-map' : '')} aria-label="Nagpur map">
    <div ref={container} className={'map-canvas' + (props.selecting ? ' picking' : '') + (props.dark && ready === 'leaflet' ? ' dim-tiles' : '')} />
    {!props.compact && <>
      <div className="map-controls">
        <button title="Zoom in" aria-label="Zoom in" onClick={() => zoom(1)}><Plus size={18}/></button>
        <button title="Zoom out" aria-label="Zoom out" onClick={() => zoom(-1)}><Minus size={18}/></button>
        <button title="Recenter map" aria-label="Recenter map" onClick={recenter}><Crosshair size={18}/></button>
        {ready === 'google' && <button title="North up" aria-label="North up" onClick={() => { gmap.current?.setHeading(0); gmap.current?.setTilt(0); }}><Compass size={18}/></button>}
        {ready === 'google' && (
          <button
            className={showTraffic ? 'on' : ''}
            title="Toggle traffic"
            aria-label="Toggle traffic"
            aria-pressed={showTraffic}
            onClick={() => setShowTraffic(!showTraffic)}
          >
            <Layers3 size={18}/>
          </button>
        )}
      </div>
      <div className="map-legend">
        <span><i className="green"/>Open</span>
        <span><i className="amber"/>Filling</span>
        <span><i className="red"/>Full</span>
      </div>
    </>}
    {!ready && !mapNote && <div className="map-note" role="status">Loading map…</div>}
    {mapNote && <div className="map-note" role="status">{mapNote}</div>}
  </section>;
}
