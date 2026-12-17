import { useEffect, useRef, useState } from 'react';
import { MapPin, Search, X } from 'lucide-react';
import { landmarks, nagpur } from '@lane/simulator/scenarios/nagpur';
import type { Point } from '@lane/core';
import { mapsApi } from './map';
import { readProfile } from './bookings-api';
import { browserQuota } from './quota';

type Suggestion = { name: string; subtitle: string; select: () => Promise<Point>; provider?: 'google' };

const suggestionCache = new Map<string, Suggestion[]>();
const placeCoordCache = new Map<string, Point>();

export function DestinationSearch({ name, onSelect, onError }: { name: string; onSelect: (name: string, point: Point, provider?: 'google') => void; onError: (error: unknown) => void }) {
  const [value, setValue] = useState(name);
  const [open, setOpen] = useState(false);
  const [remote, setRemote] = useState<Suggestion[]>([]);
  const [index, setIndex] = useState(-1);
  const token = useRef<google.maps.places.AutocompleteSessionToken | undefined>(undefined);
  const [recent, setRecent] = useState<{ name: string; point: Point }[]>(() => {
    try { return JSON.parse(localStorage.getItem('lane-recent-destinations') ?? '[]'); } catch { return []; }
  });

  useEffect(() => setValue(name), [name]);

  useEffect(() => {
    let cancelled = false;
    const trimmed = value.trim();
    if (!open || trimmed.length < 3 || !import.meta.env.VITE_GOOGLE_MAPS_BROWSER_KEY) return;

    const cacheKey = trimmed.toLowerCase();
    const cached = suggestionCache.get(cacheKey);
    if (cached) {
      setRemote(cached);
      return;
    }

    const timer = setTimeout(async () => {
      if (!browserQuota.tryConsume('places_autocomplete')) {
        if (!cancelled) setRemote([]);
        return;
      }
      try {
        const maps = await mapsApi();
        const places = await maps.importLibrary('places') as google.maps.PlacesLibrary;
        token.current ??= new places.AutocompleteSessionToken();
        const { suggestions } = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
          input: trimmed,
          sessionToken: token.current,
          locationBias: { center: nagpur, radius: 15000 },
          includedRegionCodes: ['in'],
        });
        const mapped: Suggestion[] = suggestions.flatMap(({ placePrediction }) => !placePrediction ? [] : [{
          name: placePrediction.mainText?.text ?? placePrediction.text.text,
          subtitle: placePrediction.secondaryText?.text ?? 'Destination',
          provider: 'google' as const,
          select: async () => {
            const place = placePrediction.toPlace();
            const cachedPoint = place.id ? placeCoordCache.get(place.id) : undefined;
            if (cachedPoint) return cachedPoint;
            if (!browserQuota.tryConsume('places_details')) {
              throw new Error('We couldn’t load that destination right now. Try picking from suggested places.');
            }
            await place.fetchFields({ fields: ['location'] });
            token.current = undefined;
            if (!place.location) throw new Error('Could not find coordinates for that place.');
            const coords = place.location.toJSON();
            if (place.id) placeCoordCache.set(place.id, coords);
            return coords;
          },
        }]);
        if (suggestionCache.size > 60) {
          const oldest = suggestionCache.keys().next().value;
          if (oldest) suggestionCache.delete(oldest);
        }
        suggestionCache.set(cacheKey, mapped);
        if (!cancelled) setRemote(mapped);
      } catch {
        if (!cancelled) setRemote([]);
      }
    }, 500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [value, open]);

  const saved = readProfile().saved.map(item => ({ ...item, subtitle: item.shortcut === 'home' ? 'Home' : item.shortcut === 'work' ? 'Work' : 'Saved place' }));
  const local = [...saved, ...recent.map(item => ({ ...item, subtitle: 'Recent destination' })),
    ...landmarks.map(item => ({ ...item, subtitle: 'Nagpur landmark' }))]
    .filter((item, idx, items) => items.findIndex(place => place.name === item.name) === idx)
    .filter(item => !value.trim() || item.name.toLowerCase().includes(value.toLowerCase()) || item.subtitle.toLowerCase().includes(value.toLowerCase()))
    .map(item => ({ ...item, select: async () => item.point }));
  const suggestions = [...local.slice(0, 6), ...remote.slice(0, 5)];

  async function select(choice: Suggestion) {
    try {
      const point = await choice.select();
      if (readProfile().privacy?.saveSearchHistory ?? true) {
        const next = [{ name: choice.name, point }, ...recent.filter(item => item.name !== choice.name)].slice(0, 5);
        setRecent(next);
        localStorage.setItem('lane-recent-destinations', JSON.stringify(next));
      }
      onSelect(choice.name, point, choice.provider);
      setValue(choice.name);
      setOpen(false);
    } catch (error) {
      onError(error);
    }
  }

  return (
    <div className="destination-search" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <div className="input-shell">
        <Search size={17}/>
        <input
          id="destination"
          aria-label="Destination"
          role="combobox"
          aria-expanded={open && !!suggestions.length}
          aria-controls="place-options"
          aria-activedescendant={index >= 0 ? 'place-' + index : undefined}
          autoComplete="off"
          placeholder="Where do you want to go?"
          value={value}
          onFocus={() => setOpen(true)}
          onChange={event => {
            setValue(event.target.value); setRemote([]); setOpen(true); setIndex(-1);
            if (!event.target.value) onSelect('', nagpur);
          }}
          onKeyDown={event => {
            if (event.key === 'Escape') setOpen(false);
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault(); setOpen(true);
              setIndex(previous => Math.max(0, Math.min(suggestions.length - 1, previous + (event.key === 'ArrowDown' ? 1 : -1))));
            }
            if (event.key === 'Enter' && open && suggestions[index < 0 ? 0 : index]) {
              event.preventDefault(); void select(suggestions[index < 0 ? 0 : index]);
            }
          }}
        />
        {value && <button aria-label="Clear destination" onClick={() => { setValue(''); setRemote([]); setOpen(true); onSelect('', nagpur); }}><X size={15}/></button>}
      </div>
      {open && (
        <div className="place-options" id="place-options" role="listbox" aria-label="Destinations">
          {suggestions.map((choice, i) => (
            <button id={'place-' + i} key={choice.name + i} role="option" aria-selected={i === index} onClick={() => void select(choice)}>
              <MapPin size={16}/><span><strong>{choice.name}</strong><small>{choice.subtitle}</small></span>
            </button>
          ))}
          {!suggestions.length && <p>Choose a destination on the map.</p>}
        </div>
      )}
    </div>
  );
}
