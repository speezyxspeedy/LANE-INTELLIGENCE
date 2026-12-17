import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import {
  Activity, ArrowRight, CarFront, Check, ChevronDown, Clock3, Compass,
  Footprints, LocateFixed, Navigation, ParkingSquare, Pause, Play, RotateCcw, Search, Timer,
} from 'lucide-react';
import { countdown } from './bookings-api';
import {
  STORY_DURATION,
  STORY_STAGES,
  evaluateHeroCity,
  formatTimerSeconds,
  getStorySnapshot,
  type CityZoneId,
  type StorySnapshot,
} from './scene/city-data';
import { LaneCityScene } from './scene/LaneCityScene';
import './landing.css';

gsap.registerPlugin(ScrollTrigger);

function StaticCityFallback({ snapshot, onSelectZone }: { snapshot: StorySnapshot; onSelectZone: (id: CityZoneId) => void }) {
  return (
    <div style={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center', padding: 24, background: 'linear-gradient(155deg,#e9efe8 0%,#dce7dc 100%)' }}>
      <svg viewBox="0 0 420 260" width="100%" height="100%" aria-label="LANE architectural city map preview">
        <rect x="20" y="20" width="380" height="220" rx="18" fill="#f5f8f5" stroke="#c8d6ca" />
        <rect x="28" y="122" width="364" height="32" rx="6" fill="#2d3a3d" />
        <rect x="194" y="28" width="28" height="204" rx="6" fill="#2d3a3d" />
        <path d="M96 138 L96 66 L300 66 L300 54" fill="none" stroke="#a6ea6a" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
        <line x1="40" y1="138" x2="380" y2="138" stroke={snapshot.congestionLevel > 0.3 ? '#d85c3a' : '#359c62'} strokeWidth="5" strokeDasharray="10 6" />
        {snapshot.zones.map((z, idx) => {
          const cx = idx === 0 ? 300 : idx === 1 ? 300 : 120;
          const cy = idx === 0 ? 52 : 190;
          return (
            <g key={z.id} onClick={() => onSelectZone(z.id)} style={{ cursor: 'pointer' }}>
              <rect x={cx - 32} y={cy - 16} width="64" height="32" rx="10" fill={z.isRecommended ? '#18382b' : '#ffffff'} stroke="#6bbf68" strokeWidth="2" />
              <text x={cx} y={cy + 4} textAnchor="middle" fontSize="11" fontWeight="800" fill={z.isRecommended ? '#c2f48c' : '#18382b'}>
                P · {z.available}
              </text>
            </g>
          );
        })}
        <circle cx={snapshot.parkedComplete ? 300 : 180} cy={snapshot.parkedComplete ? 52 : 66} r="9" fill="#18382b" stroke="#c2f48c" strokeWidth="3" />
      </svg>
    </div>
  );
}

export function LandingPage({ onExplore }: { onExplore: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const [reducedMotion] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  );
  const [simplified, setSimplified] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth < 768,
  );
  const [paused, setPaused] = useState(reducedMotion);
  const [visible, setVisible] = useState(true);
  const [storyTime, setStoryTime] = useState(0);
  const storyTimeRef = useRef(0);
  const [extraExtend, setExtraExtend] = useState(0);
  const [manualZone, setManualZone] = useState<CityZoneId | null>(null);
  const [hoveredZone, setHoveredZone] = useState<CityZoneId | null>(null);

  // Interactive Scroll Storytelling Section States
  const [activeStageCard, setActiveStageCard] = useState(0);
  const [smartDuration, setSmartDuration] = useState<30 | 60 | 120>(60);
  const [reservedBays, setReservedBays] = useState<number[]>([2, 6, 9]);
  const [occupiedBays] = useState<number[]>([1, 4, 7, 10]);
  const [simTrafficSlider, setSimTrafficSlider] = useState(0.78);
  const [demoTimerSec, setDemoTimerSec] = useState(3560);

  // Responsive mobile downgrade detection & page visibility optimization.
  useEffect(() => {
    const onResize = () => setSimplified(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    let inView = true;
    const sync = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver(entries => {
      inView = entries[0]?.isIntersecting ?? true;
      sync();
    }, { threshold: 0.08 });
    observer.observe(el);
    document.addEventListener('visibilitychange', sync);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  // Story timeline driver: 60fps ref for smooth 3D vehicles + 10Hz React state sync for crisp UI overlays.
  useEffect(() => {
    if (paused || !visible) return;
    let rafId = 0;
    let last = performance.now();
    let uiSyncAccum = 0;
    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      storyTimeRef.current = (storyTimeRef.current + dt) % STORY_DURATION;
      uiSyncAccum += dt;
      if (uiSyncAccum >= 0.1) {
        uiSyncAccum = 0;
        setStoryTime(storyTimeRef.current);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [paused, visible]);

  // Live ticking 1-second timer in Section D (Active Parking showcase).
  useEffect(() => {
    if (reducedMotion) return;
    const id = window.setInterval(() => {
      setDemoTimerSec(prev => (prev > 0 ? prev - 1 : 3600));
    }, 1000);
    return () => clearInterval(id);
  }, [reducedMotion]);

  // GSAP ScrollTrigger choreography below the hero with full cleanup & reduced-motion support.
  useEffect(() => {
    if (reducedMotion || !rootRef.current) return;
    const ctx = gsap.context(() => {
      gsap.utils.toArray<HTMLElement>('.story-reveal').forEach(section => {
        gsap.fromTo(
          section,
          { y: 26, opacity: 0 },
          {
            y: 0,
            opacity: 1,
            duration: 0.7,
            ease: 'power2.out',
            scrollTrigger: {
              trigger: section,
              start: 'top 84%',
              once: true,
            },
          },
        );
      });
    }, rootRef);
    return () => ctx.revert();
  }, [reducedMotion]);

  const snapshot = useMemo(() => getStorySnapshot(storyTime, extraExtend), [storyTime, extraExtend]);
  const activeRouteZone = manualZone ?? snapshot.recommendedZone.id;
  const activeZone = snapshot.zones.find(z => z.id === activeRouteZone) ?? snapshot.recommendedZone;

  const trafficComparisonZones = useMemo(() => evaluateHeroCity(simTrafficSlider, false), [simTrafficSlider]);
  const sideLaneEval = trafficComparisonZones.find(z => z.id === 'garden-lane')!;
  const mainBayEval = trafficComparisonZones.find(z => z.id === 'market-avenue')!;

  const timerProgress = Math.max(0, Math.min(1, snapshot.sessionSecondsLeft / (3600 + extraExtend)));
  const ringCircumference = 2 * Math.PI * 28;
  const demoProgress = Math.max(0, Math.min(1, demoTimerSec / 3600));

  function jumpToStage(startTime: number) {
    setManualZone(null);
    storyTimeRef.current = startTime + 0.05;
    setStoryTime(storyTimeRef.current);
  }

  function replaySequence() {
    setManualZone(null);
    setExtraExtend(0);
    storyTimeRef.current = 0;
    setStoryTime(0);
    setPaused(false);
  }

  return (
    <div className="landing-page" ref={rootRef}>
      {/* CINEMATIC INTERACTIVE 3D HERO */}
      <section className="landing-hero" aria-label="LANE interactive 3D showcase">
        <div className="hero-copy">
          <div className="hero-brand-pill">
            <i />
            <span>LANE · Urban Parking &amp; Navigation</span>
          </div>

          <h1 className="hero-headline">
            Explore parking.<br />
            Navigate smarter.<br />
            <span className="hero-lime-line">Park on time.</span>
          </h1>

          <p className="hero-subcopy">
            Find the right parking, avoid unnecessary traffic and manage your journey from start to finish.
          </p>

          <div className="hero-ctas">
            <button type="button" className="hero-cta-primary" onClick={onExplore}>
              <Navigation size={18} /> Explore Parking <ArrowRight size={17} />
            </button>
            <a className="hero-cta-secondary" href="#how-lane-works">
              See How It Works <ChevronDown size={16} />
            </a>
          </div>

          <div className="hero-playback">
            <div className="hero-playback-top">
              <span style={{ fontSize: 12, fontWeight: 800 }}>
                {snapshot.stage.index}. {snapshot.stage.caption}
              </span>
              <div className="hero-playback-actions">
                <button type="button" onClick={() => setPaused(!paused)} aria-label={paused ? 'Play animation' : 'Pause animation'}>
                  {paused ? <Play size={13} /> : <Pause size={13} />} {paused ? 'Play' : 'Pause'}
                </button>
                <button type="button" onClick={replaySequence} aria-label="Replay sequence">
                  <RotateCcw size={13} /> Replay
                </button>
              </div>
            </div>
            <div className="hero-scene-pills" role="tablist" aria-label="Story scenes">
              {STORY_STAGES.map(stage => (
                <button
                  key={stage.id}
                  type="button"
                  role="tab"
                  aria-selected={snapshot.stage.id === stage.id}
                  className={snapshot.stage.id === stage.id ? 'active' : ''}
                  onClick={() => jumpToStage(stage.start)}
                >
                  {stage.label}
                </button>
              ))}
            </div>
            <span className="hero-disclosure">
              Illustrative city preview · Live telemetry &amp; reservations run inside Explore.
            </span>
          </div>
        </div>

        <div className="hero-stage" ref={stageRef}>
          <LaneCityScene
            snapshot={snapshot}
            storyTimeRef={storyTimeRef}
            activeRouteZone={activeRouteZone}
            selectedZoneId={activeRouteZone}
            hoveredZoneId={hoveredZone}
            focusedZone={manualZone}
            paused={paused}
            simplified={simplified}
            visible={visible}
            onSelectZone={id => setManualZone(prev => (prev === id ? null : id))}
            onHoverZone={setHoveredZone}
            fallback={<StaticCityFallback snapshot={snapshot} onSelectZone={id => setManualZone(prev => (prev === id ? null : id))} />}
          />

          {/* Synchronized Top Perimeter Overlays */}
          <div className="hero-overlay-top">
            <div className="overlay-search-pill">
              <Search size={15} />
              <span>Sitabuldi Market</span>
            </div>
            <div className={'overlay-traffic-chip' + (snapshot.congestionLevel > 0.35 ? ' hot' : '')}>
              <span className="dot" />
              <span>
                {snapshot.congestionLevel > 0.35 ? 'Main road congested · Side lane clear' : 'Traffic flowing normally'}
              </span>
            </div>
          </div>

          {/* Synchronized Story Card synced 1:1 to Simulation & @lane/core */}
          <div className="hero-overlay-bottom">
            <AnimatePresence mode="wait">
              {snapshot.stage.id === 'session' ? (
                <motion.div
                  key="session"
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.25 }}
                  className="hero-float-card"
                >
                  <div className="hero-float-card-head">
                    <div>
                      <h3>Parking active</h3>
                      <small>{snapshot.recommendedZone.name} · Slot 01</small>
                    </div>
                    <span className="hero-spot-pill">9 available</span>
                  </div>
                  <div className="hero-session-row">
                    <div className="mini-ring" role="timer" aria-label="Simulated active parking countdown">
                      <svg viewBox="0 0 68 68">
                        <circle cx="34" cy="34" r="28" fill="none" stroke="#e4ece5" strokeWidth="6" />
                        <circle
                          cx="34"
                          cy="34"
                          r="28"
                          fill="none"
                          stroke="#287a4e"
                          strokeWidth="6"
                          strokeLinecap="round"
                          strokeDasharray={ringCircumference}
                          strokeDashoffset={ringCircumference * (1 - timerProgress)}
                        />
                      </svg>
                      <span>{formatTimerSeconds(snapshot.sessionSecondsLeft)}</span>
                    </div>
                    <div>
                      <strong style={{ fontSize: 13, display: 'block', color: '#12251f' }}>1-hour session</strong>
                      <span style={{ fontSize: 12, color: '#55685f' }}>Time remaining in Slot 01</span>
                    </div>
                  </div>
                  <div className="hero-session-actions">
                    <button type="button" onClick={() => setExtraExtend(v => v + 900)}>Extend parking</button>
                    <button type="button" className="accent" onClick={() => setManualZone('garden-lane')}>Find my car</button>
                  </div>
                </motion.div>
              ) : snapshot.stage.id === 'navigate' || snapshot.stage.id === 'park' ? (
                <motion.div
                  key="nav"
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.25 }}
                  className="hero-float-card"
                >
                  <div className="hero-float-card-head">
                    <div>
                      <h3>{snapshot.parkedComplete ? 'Parked in Slot 01' : activeZone.upcomingTurn}</h3>
                      <small>{activeZone.name}</small>
                    </div>
                    <span className="hero-spot-pill">{activeZone.available} available</span>
                  </div>
                  <div className="hero-card-metrics">
                    <span><Navigation size={14} /> {snapshot.parkedComplete ? 'Arrived' : `${snapshot.remainingMeters} m`}</span>
                    <span><Clock3 size={14} /> {snapshot.parkedComplete ? 'Slot updated' : `ETA ${snapshot.etaMinutes} min`}</span>
                  </div>
                </motion.div>
              ) : (
                <motion.div
                  key="rec"
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.25 }}
                  className="hero-float-card"
                >
                  <div className="hero-float-card-head">
                    <div>
                      <h3>{activeZone.name}</h3>
                      <small>{activeZone.isRecommended ? 'Best match via LANE' : 'Alternative zone'} · {activeZone.shortType}</small>
                    </div>
                    <span className="hero-spot-pill">{activeZone.available} available</span>
                  </div>
                  <div className="hero-card-metrics">
                    <span><CarFront size={14} /> {activeZone.driveMin} min drive</span>
                    <span><Footprints size={14} /> {activeZone.walkMin} min walk</span>
                  </div>
                  <div className="hero-zone-tabs">
                    {snapshot.zones.map(z => (
                      <button
                        key={z.id}
                        type="button"
                        className={activeRouteZone === z.id ? 'active' : ''}
                        onClick={() => setManualZone(prev => (prev === z.id ? null : z.id))}
                      >
                        {z.name.split(' ')[0]} · {z.available}
                      </button>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </section>

      {/* SECTION A — HOW LANE WORKS */}
      <section id="how-lane-works" className="story-band story-reveal">
        <div className="story-header">
          <span className="story-kicker">How LANE works</span>
          <h2>One calm flow from search to parked car.</h2>
          <p>Click or scroll through every step of your trip before opening the live map.</p>
        </div>
        <div className="four-stage-grid">
          {[
            {
              title: 'Explore',
              desc: 'Search your destination and surface nearby lots, garages, and legal street bays on the map.',
              Icon: Compass,
              visual: (
                <motion.div animate={{ scale: activeStageCard === 0 ? [1, 1.08, 1] : 1 }} transition={{ repeat: Infinity, duration: 2.4 }}>
                  <Search size={28} color="#18382b" />
                </motion.div>
              ),
            },
            {
              title: 'Compare',
              desc: 'LANE scores arrival availability, walking distance, and side-lane congestion together.',
              Icon: Activity,
              visual: (
                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', height: 42 }}>
                  <motion.span animate={{ height: [16, 36, 26] }} transition={{ repeat: Infinity, duration: 2.2 }} style={{ width: 12, borderRadius: 4, background: '#18382b' }} />
                  <motion.span animate={{ height: [30, 18, 34] }} transition={{ repeat: Infinity, duration: 2.2 }} style={{ width: 12, borderRadius: 4, background: '#7bc96c' }} />
                  <motion.span animate={{ height: [20, 28, 16] }} transition={{ repeat: Infinity, duration: 2.2 }} style={{ width: 12, borderRadius: 4, background: '#cbd6ce' }} />
                </div>
              ),
            },
            {
              title: 'Navigate',
              desc: 'Follow turn-by-turn routes along quieter side lanes that avoid bottlenecked intersections.',
              Icon: Navigation,
              visual: (
                <motion.div animate={{ x: [-12, 12, -12] }} transition={{ repeat: Infinity, duration: 2.8, ease: 'easeInOut' }}>
                  <CarFront size={28} color="#18382b" />
                </motion.div>
              ),
            },
            {
              title: 'Park',
              desc: 'Check into your reserved or street bay with a persistent countdown and walking route back.',
              Icon: ParkingSquare,
              visual: (
                <motion.div animate={{ rotate: [0, 360] }} transition={{ repeat: Infinity, duration: 8, ease: 'linear' }}>
                  <Timer size={28} color="#287a4e" />
                </motion.div>
              ),
            },
          ].map((item, idx) => (
            <motion.article
              key={item.title}
              className="stage-card"
              whileHover={{ y: -4 }}
              onMouseEnter={() => setActiveStageCard(idx)}
            >
              <div className="stage-visual">{item.visual}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="hero-spot-pill">0{idx + 1}</span>
                <h3 style={{ fontSize: 19 }}>{item.title}</h3>
              </div>
              <p className="quiet-copy">{item.desc}</p>
            </motion.article>
          ))}
        </div>
      </section>

      {/* SECTION B — SMART PARKING */}
      <section className="story-band story-reveal">
        <div className="story-split">
          <div className="story-header" style={{ marginBottom: 0 }}>
            <span className="story-kicker">Time-based smart parking</span>
            <h2>Book only the exact window you need.</h2>
            <p>
              Managed bays are allocated across time windows so two drivers are never directed to the same occupied spot.
              Tap any green bay to hold a {smartDuration === 60 ? '1-hour' : `${smartDuration}-minute`} window.
            </p>
            <div className="segmented" style={{ marginTop: 10 }}>
              {([30, 60, 120] as const).map(dur => (
                <button key={dur} type="button" className={smartDuration === dur ? 'selected' : ''} onClick={() => setSmartDuration(dur)}>
                  {dur === 60 ? '1 hour' : dur === 120 ? '2 hours' : '30 min'}
                </button>
              ))}
            </div>
          </div>

          <div className="story-panel">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <strong>Garden Side Lane · Bay Status</strong>
              <span className="hero-spot-pill">{12 - reservedBays.length - occupiedBays.length} Available</span>
            </div>
            <div className="bay-grid">
              {Array.from({ length: 12 }).map((_, idx) => {
                const bay = idx + 1;
                const isOccupied = occupiedBays.includes(bay);
                const isReserved = reservedBays.includes(bay);
                const cls = isOccupied ? 'occupied' : isReserved ? 'reserved' : 'available';
                return (
                  <button
                    key={bay}
                    type="button"
                    className={'bay-tile ' + cls}
                    disabled={isOccupied}
                    onClick={() => setReservedBays(prev => (prev.includes(bay) ? prev.filter(x => x !== bay) : [...prev, bay]))}
                  >
                    <span>P{String(bay).padStart(2, '0')}</span>
                    <small>{isOccupied ? 'Occupied' : isReserved ? 'Reserved' : 'Open'}</small>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* SECTION C — TRAFFIC-AWARE NAVIGATION */}
      <section className="story-band story-reveal">
        <div className="story-split">
          <div className="story-panel">
            <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 700 }}>
              <span>Main avenue traffic buildup: {Math.round(simTrafficSlider * 100)}%</span>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={simTrafficSlider}
                onChange={e => setSimTrafficSlider(Number(e.target.value))}
                style={{ accentColor: '#18382b' }}
              />
            </label>
            <div className="route-compare-bars">
              {[sideLaneEval, mainBayEval].map(item => (
                <div key={item.id} className={'route-compare-card' + (item.isRecommended ? ' winner' : '')}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>{item.name}</strong>
                    <span className="hero-spot-pill">{item.isRecommended ? 'Recommended' : 'Slower'}</span>
                  </div>
                  <div className="hero-card-metrics">
                    <span><CarFront size={14} /> {item.driveMin} min drive</span>
                    <span><Footprints size={14} /> {item.walkMin} min walk</span>
                    <span>{item.available} spots</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="story-header" style={{ marginBottom: 0 }}>
            <span className="story-kicker">Traffic-aware routing</span>
            <h2>Avoid queueing just to reach a closer curb.</h2>
            <p>
              Adjust main-road congestion to watch LANE’s scoring model weigh added driving delay and curb stress
              against a quick 2-minute walk from a calm side lane.
            </p>
          </div>
        </div>
      </section>

      {/* SECTION D — ACTIVE PARKING */}
      <section className="story-band story-reveal">
        <div className="story-split">
          <div className="story-header" style={{ marginBottom: 0 }}>
            <span className="story-kicker">Active parking manager</span>
            <h2>Stay relaxed while you run errands.</h2>
            <p>
              Track your exact time remaining across devices, add time in one tap if plans run long,
              or start walking directions straight back to your car.
            </p>
          </div>

          <div className="story-panel">
            <div className="reservation-header">
              <span className="booking-glyph"><Check size={20} /></span>
              <div>
                <h3>Garden Side Lane</h3>
                <p>Slot 01 · Confirmed</p>
              </div>
              <span className="status-chip">Parked</span>
            </div>
            <div className="timer-wrap">
              <div
                className="parking-timer"
                style={{ '--progress': demoProgress } as React.CSSProperties}
              >
                <span>
                  {countdown(demoTimerSec * 1000)}
                  <small>Time left</small>
                </span>
              </div>
              <dl className="booking-facts">
                <div><dt>Parking</dt><dd>Garden Side Lane</dd></div>
                <div><dt>Slot</dt><dd>Space 01</dd></div>
                <div><dt>Status</dt><dd>Session active</dd></div>
              </dl>
            </div>
            <div className="action-row">
              <button type="button" className="secondary" onClick={() => setDemoTimerSec(s => s + 900)}>
                Extend +15m
              </button>
              <button type="button" className="secondary" onClick={onExplore}>
                <LocateFixed size={15} /> Find my car
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION E — START EXPLORING */}
      <section className="story-band">
        <div className="final-cta-banner">
          <div>
            <h2>Find your next parking spot.</h2>
            <p>Open the live map to detect your location, search destinations, and reserve nearby parking.</p>
          </div>
          <button type="button" className="final-cta-btn" onClick={onExplore}>
            Explore Parking <ArrowRight size={18} />
          </button>
        </div>
      </section>
    </div>
  );
}
