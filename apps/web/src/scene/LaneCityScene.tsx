import { Component, Suspense, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import * as THREE from 'three';
import {
  CITY_BUILDINGS,
  CROSS_AVENUE_LOOP,
  MAIN_EASTBOUND_LOOP,
  SIDE_DISTRICT_LOOP,
  getStorySnapshot,
  type BuildingSpec,
  type CityZoneId,
  type EvaluatedCityZone,
  type HeroSceneId,
  type RoadSpline,
  type StorySnapshot,
  zoneRouteSpline,
} from './city-data';

// Detect WebGL capability & software rasterizers (SwiftShader/llvmpipe) to adapt quality safely.
export function detectWebGLProfile(): { available: boolean; software: boolean } {
  if (typeof window === 'undefined' || typeof document === 'undefined') return { available: false, software: false };
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl2') || canvas.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return { available: false, software: false };
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = debugInfo ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) ?? '') : '';
    const software = /swiftshader|llvmpipe|software/i.test(renderer);
    return { available: true, software };
  } catch {
    return { available: false, software: false };
  }
}

export function isWebGLAvailable(): boolean {
  return detectWebGLProfile().available;
}

class CanvasBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

// Shared extruded sleek EV sedan silhouette so no raw box placeholders exist.
function createCarBodyGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-1.55, 0.14);
  shape.lineTo(-1.50, 0.44);
  shape.quadraticCurveTo(-1.42, 0.56, -0.92, 0.60);
  shape.quadraticCurveTo(-0.56, 0.94, -0.18, 0.98);
  shape.lineTo(0.46, 0.97);
  shape.quadraticCurveTo(0.84, 0.92, 1.12, 0.60);
  shape.quadraticCurveTo(1.48, 0.54, 1.54, 0.36);
  shape.lineTo(1.54, 0.14);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 1.24,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: 0.08,
    bevelThickness: 0.08,
  });
  geo.center();
  // Rotate so forward direction points along +Z and wheels sit symmetrically along X.
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function SedanMesh({
  color,
  hero = false,
  braking = false,
  wheelSpeed = 0,
  steerAngle = 0,
  steerRef,
  speedRef,
  showBeacon = false,
}: {
  color: string;
  hero?: boolean;
  braking?: boolean;
  wheelSpeed?: number;
  steerAngle?: number;
  steerRef?: React.MutableRefObject<number>;
  speedRef?: React.MutableRefObject<number>;
  showBeacon?: boolean;
}) {
  const flRef = useRef<THREE.Group>(null);
  const frRef = useRef<THREE.Group>(null);
  const rlRef = useRef<THREE.Mesh>(null);
  const rrRef = useRef<THREE.Mesh>(null);
  const flSpinRef = useRef<THREE.Mesh>(null);
  const frSpinRef = useRef<THREE.Mesh>(null);

  const shared = useMemo(() => ({
    body: createCarBodyGeometry(),
    cabinGlass: new THREE.BoxGeometry(1.16, 0.30, 1.44),
    wheel: new THREE.CylinderGeometry(0.27, 0.27, 0.18, 16),
    rim: new THREE.CylinderGeometry(0.15, 0.15, 0.20, 12),
    lightBar: new THREE.BoxGeometry(0.28, 0.08, 0.06),
    trim: new THREE.BoxGeometry(1.12, 0.05, 0.92),
  }), []);

  useEffect(() => () => {
    Object.values(shared).forEach(g => g.dispose());
  }, [shared]);

  useFrame((_, dt) => {
    const activeSpeed = speedRef ? speedRef.current : wheelSpeed;
    const step = (activeSpeed / 0.27) * Math.min(dt, 0.05);
    [flSpinRef.current, frSpinRef.current, rlRef.current, rrRef.current].forEach(w => {
      if (w) w.rotation.x += step;
    });
    const targetSteer = steerRef ? steerRef.current : steerAngle;
    if (flRef.current) flRef.current.rotation.y = THREE.MathUtils.lerp(flRef.current.rotation.y, targetSteer, 0.18);
    if (frRef.current) frRef.current.rotation.y = THREE.MathUtils.lerp(frRef.current.rotation.y, targetSteer, 0.18);
  });

  return (
    <group>
      {/* Sculpted aerodynamic body */}
      <mesh geometry={shared.body} position={[0, 0.50, 0]} castShadow receiveShadow>
        <meshStandardMaterial color={color} roughness={hero ? 0.24 : 0.34} metalness={hero ? 0.35 : 0.22} />
      </mesh>
      {/* Tinted panoramic glass greenhouse */}
      <mesh geometry={shared.cabinGlass} position={[0, 0.72, -0.08]} castShadow>
        <meshStandardMaterial color="#18272a" roughness={0.14} metalness={0.6} />
      </mesh>
      {/* Hero forest-green roof & lime trim stripe */}
      {hero && (
        <mesh geometry={shared.trim} position={[0, 0.94, -0.08]}>
          <meshStandardMaterial color="#18382b" roughness={0.3} />
        </mesh>
      )}
      {/* Front headlights */}
      <mesh geometry={shared.lightBar} position={[-0.44, 0.42, 1.56]}>
        <meshStandardMaterial color="#fff9df" emissive="#fff3bf" emissiveIntensity={hero ? 1.8 : 0.9} />
      </mesh>
      <mesh geometry={shared.lightBar} position={[0.44, 0.42, 1.56]}>
        <meshStandardMaterial color="#fff9df" emissive="#fff3bf" emissiveIntensity={hero ? 1.8 : 0.9} />
      </mesh>
      {/* Rear tail / brake lights */}
      <mesh geometry={shared.lightBar} position={[-0.44, 0.46, -1.56]}>
        <meshStandardMaterial color="#df4339" emissive="#ff3b30" emissiveIntensity={braking ? 3.2 : 0.65} />
      </mesh>
      <mesh geometry={shared.lightBar} position={[0.44, 0.46, -1.56]}>
        <meshStandardMaterial color="#df4339" emissive="#ff3b30" emissiveIntensity={braking ? 3.2 : 0.65} />
      </mesh>

      {/* Steerable Front Wheels */}
      <group ref={flRef} position={[-0.66, 0.27, 0.94]}>
        <mesh ref={flSpinRef} geometry={shared.wheel} rotation={[0, 0, Math.PI / 2]} castShadow>
          <meshStandardMaterial color="#1e2524" roughness={0.85} />
        </mesh>
        <mesh geometry={shared.rim} rotation={[0, 0, Math.PI / 2]}>
          <meshStandardMaterial color={hero ? '#c2f48c' : '#cad4ce'} metalness={0.5} roughness={0.3} />
        </mesh>
      </group>
      <group ref={frRef} position={[0.66, 0.27, 0.94]}>
        <mesh ref={frSpinRef} geometry={shared.wheel} rotation={[0, 0, Math.PI / 2]} castShadow>
          <meshStandardMaterial color="#1e2524" roughness={0.85} />
        </mesh>
        <mesh geometry={shared.rim} rotation={[0, 0, Math.PI / 2]}>
          <meshStandardMaterial color={hero ? '#c2f48c' : '#cad4ce'} metalness={0.5} roughness={0.3} />
        </mesh>
      </group>
      {/* Driven Rear Wheels */}
      <group position={[-0.66, 0.27, -0.94]}>
        <mesh ref={rlRef} geometry={shared.wheel} rotation={[0, 0, Math.PI / 2]} castShadow>
          <meshStandardMaterial color="#1e2524" roughness={0.85} />
        </mesh>
        <mesh geometry={shared.rim} rotation={[0, 0, Math.PI / 2]}>
          <meshStandardMaterial color={hero ? '#c2f48c' : '#cad4ce'} metalness={0.5} roughness={0.3} />
        </mesh>
      </group>
      <group position={[0.66, 0.27, -0.94]}>
        <mesh ref={rrRef} geometry={shared.wheel} rotation={[0, 0, Math.PI / 2]} castShadow>
          <meshStandardMaterial color="#1e2524" roughness={0.85} />
        </mesh>
        <mesh geometry={shared.rim} rotation={[0, 0, Math.PI / 2]}>
          <meshStandardMaterial color={hero ? '#c2f48c' : '#cad4ce'} metalness={0.5} roughness={0.3} />
        </mesh>
      </group>

      {/* Active session ring under Hero EV */}
      {showBeacon && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.04, 0]}>
          <ringGeometry args={[1.45, 1.82, 32]} />
          <meshBasicMaterial color="#b4ea93" transparent opacity={0.85} />
        </mesh>
      )}
    </group>
  );
}

// Detailed procedural Indian city buildings with podiums, facade glazing louvers, awnings, and rooftop details.
function ArchitecturalBuilding({ spec }: { spec: BuildingSpec }) {
  const glassColor = '#1c3a30';
  const levels = Math.max(1, Math.floor(spec.h / 2.2));
  return (
    <group position={[spec.x, 0, spec.z]}>
      {/* Base concrete plinth */}
      <mesh position={[0, 0.22, 0]} castShadow receiveShadow>
        <boxGeometry args={[spec.w + 0.3, 0.44, spec.d + 0.3]} />
        <meshStandardMaterial color="#cad3cc" roughness={0.86} />
      </mesh>
      {/* Main architectural body */}
      <mesh position={[0, spec.h / 2 + 0.2, 0]} castShadow receiveShadow>
        <boxGeometry args={[spec.w, spec.h, spec.d]} />
        <meshStandardMaterial color={spec.tone} roughness={0.78} />
      </mesh>
      {/* Horizontal glazed window ribbons per floor */}
      {Array.from({ length: levels }).map((_, i) => {
        const y = 1.45 + i * 2.0;
        if (y >= spec.h - 0.5) return null;
        return (
          <mesh key={i} position={[0, y, 0]} castShadow={false}>
            <boxGeometry args={[spec.w + 0.06, 0.72, spec.d + 0.06]} />
            <meshStandardMaterial color={glassColor} roughness={0.22} metalness={0.55} />
          </mesh>
        );
      })}
      {/* Roof parapet cap & deep emerald accent fascia */}
      <mesh position={[0, spec.h + 0.34, 0]} castShadow>
        <boxGeometry args={[spec.w + 0.16, 0.28, spec.d + 0.16]} />
        <meshStandardMaterial color={spec.accent} roughness={0.62} />
      </mesh>
      {/* Rooftop mechanical / penthouse / solar structure */}
      <mesh position={[-spec.w * 0.2, spec.h + 0.72, 0]} castShadow>
        <boxGeometry args={[spec.w * 0.36, 0.55, spec.d * 0.36]} />
        <meshStandardMaterial color="#bfc8c1" roughness={0.74} />
      </mesh>
      {spec.style === 'modern' && (
        <mesh position={[spec.w * 0.2, spec.h + 0.62, 0]} rotation={[-0.28, 0, 0]}>
          <boxGeometry args={[spec.w * 0.32, 0.06, spec.d * 0.36]} />
          <meshStandardMaterial color="#1f4956" roughness={0.2} metalness={0.65} />
        </mesh>
      )}
      {/* Shopfront awning on commercial Indian market blocks */}
      {spec.awning && (
        <mesh position={[0, 1.4, spec.d / 2 + 0.38]} rotation={[0.35, 0, 0]} castShadow>
          <boxGeometry args={[spec.w - 0.2, 0.10, 0.92]} />
          <meshStandardMaterial color={spec.awning} roughness={0.7} />
        </mesh>
      )}
    </group>
  );
}

// Instanced roadside trees + streetlights + lane markings for 60fps mobile/desktop performance.
function InstancedUrbanDetails({ simplified }: { simplified: boolean }) {
  const treeCoords: [number, number][] = useMemo(() => {
    const all: [number, number][] = [
      [-21, -4.6], [-16.6, -4.6], [-10.8, -11.6], [-4.5, -11.6], [2.2, -11.6],
      [9.5, -11.4], [19.8, -14.8], [-16.4, 6.2], [-7.5, 6.2], [4.8, 6.2],
      [18.2, 6.2], [-18.2, 16.5], [-4.5, 16.5], [14.5, 16.5], [22.2, -2.5],
      [-25.5, 14.5], [3.6, -18.2],
    ];
    return simplified ? all.filter((_, idx) => idx % 2 === 0) : all;
  }, [simplified]);

  const poleCoords: [number, number][] = useMemo(() => {
    const all: [number, number][] = [
      [-18, -4.2], [-10, -4.2], [4, -4.2], [14, -4.2],
      [-18, 5.8], [-6, 5.8], [6, 5.8], [16, 5.8],
      [-11.2, -8.8], [4, -8.8], [16, -8.8],
    ];
    return simplified ? all.filter((_, idx) => idx % 2 === 0) : all;
  }, [simplified]);

  const roadDashes: { pos: [number, number, number]; rot: number; len: number }[] = useMemo(() => {
    const items: { pos: [number, number, number]; rot: number; len: number }[] = [];
    for (let x = -28; x <= 28; x += 3.6) {
      if (Math.abs(x + 0.2) < 5.2) continue;
      items.push({ pos: [x, 0.085, 0.8], rot: 0, len: 1.8 });
    }
    for (let z = -20; z <= 20; z += 3.6) {
      if (Math.abs(z - 0.8) < 5.0) continue;
      items.push({ pos: [-0.2, 0.085, z], rot: Math.PI / 2, len: 1.8 });
    }
    return items;
  }, []);

  const trunkRef = useRef<THREE.InstancedMesh>(null);
  const canopyRef = useRef<THREE.InstancedMesh>(null);
  const crownRef = useRef<THREE.InstancedMesh>(null);
  const poleRef = useRef<THREE.InstancedMesh>(null);
  const lampRef = useRef<THREE.InstancedMesh>(null);
  const dashRef = useRef<THREE.InstancedMesh>(null);

  useEffect(() => {
    const dummy = new THREE.Object3D();
    treeCoords.forEach(([x, z], i) => {
      const scale = 0.88 + ((i * 37) % 5) * 0.08;
      dummy.position.set(x, 0.65 * scale, z);
      dummy.scale.set(scale, scale, scale);
      dummy.rotation.set(0, i * 0.6, 0);
      dummy.updateMatrix();
      trunkRef.current?.setMatrixAt(i, dummy.matrix);

      dummy.position.set(x, 1.55 * scale, z);
      dummy.scale.set(scale, scale * 0.9, scale);
      dummy.updateMatrix();
      canopyRef.current?.setMatrixAt(i, dummy.matrix);

      dummy.position.set(x + 0.22, 2.05 * scale, z - 0.15);
      dummy.scale.set(scale * 0.68, scale * 0.68, scale * 0.68);
      dummy.updateMatrix();
      crownRef.current?.setMatrixAt(i, dummy.matrix);
    });
    if (trunkRef.current) trunkRef.current.instanceMatrix.needsUpdate = true;
    if (canopyRef.current) canopyRef.current.instanceMatrix.needsUpdate = true;
    if (crownRef.current) crownRef.current.instanceMatrix.needsUpdate = true;

    poleCoords.forEach(([x, z], i) => {
      dummy.position.set(x, 1.35, z);
      dummy.scale.set(1, 1, 1);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      poleRef.current?.setMatrixAt(i, dummy.matrix);

      dummy.position.set(x, 2.75, z);
      dummy.updateMatrix();
      lampRef.current?.setMatrixAt(i, dummy.matrix);
    });
    if (poleRef.current) poleRef.current.instanceMatrix.needsUpdate = true;
    if (lampRef.current) lampRef.current.instanceMatrix.needsUpdate = true;

    roadDashes.forEach(({ pos, rot, len }, i) => {
      dummy.position.set(pos[0], pos[1], pos[2]);
      dummy.rotation.set(0, rot, 0);
      dummy.scale.set(len, 1, 1);
      dummy.updateMatrix();
      dashRef.current?.setMatrixAt(i, dummy.matrix);
    });
    if (dashRef.current) dashRef.current.instanceMatrix.needsUpdate = true;
  }, [treeCoords, poleCoords, roadDashes]);

  return (
    <group>
      <instancedMesh ref={trunkRef} args={[undefined, undefined, treeCoords.length]} castShadow>
        <cylinderGeometry args={[0.10, 0.15, 1.3, 8]} />
        <meshStandardMaterial color="#68513c" roughness={0.9} />
      </instancedMesh>
      <instancedMesh ref={canopyRef} args={[undefined, undefined, treeCoords.length]} castShadow receiveShadow>
        <icosahedronGeometry args={[0.85, 1]} />
        <meshStandardMaterial color="#2f6e49" roughness={0.85} />
      </instancedMesh>
      <instancedMesh ref={crownRef} args={[undefined, undefined, treeCoords.length]} castShadow>
        <icosahedronGeometry args={[0.65, 1]} />
        <meshStandardMaterial color="#468b60" roughness={0.82} />
      </instancedMesh>
      <instancedMesh ref={poleRef} args={[undefined, undefined, poleCoords.length]}>
        <cylinderGeometry args={[0.045, 0.06, 2.7, 6]} />
        <meshStandardMaterial color="#263438" metalness={0.5} roughness={0.5} />
      </instancedMesh>
      <instancedMesh ref={lampRef} args={[undefined, undefined, poleCoords.length]}>
        <boxGeometry args={[0.32, 0.1, 0.16]} />
        <meshStandardMaterial color="#f6ebc4" emissive="#ffe599" emissiveIntensity={1.2} />
      </instancedMesh>
      <instancedMesh ref={dashRef} args={[undefined, undefined, roadDashes.length]}>
        <boxGeometry args={[1, 0.02, 0.16]} />
        <meshStandardMaterial color="#e7ebe7" roughness={0.6} />
      </instancedMesh>
    </group>
  );
}

// 4-corner traffic lights synchronized with background traffic flow.
function TrafficSignals({ ewGreen }: { ewGreen: boolean }) {
  const spots: { pos: [number, number, number]; rot: number; green: boolean }[] = [
    { pos: [-5.3, 0, -4.4], rot: 0, green: ewGreen },
    { pos: [4.8, 0, 5.9], rot: Math.PI, green: ewGreen },
    { pos: [-5.3, 0, 5.9], rot: Math.PI / 2, green: !ewGreen },
    { pos: [4.8, 0, -4.4], rot: -Math.PI / 2, green: !ewGreen },
  ];
  return (
    <group>
      {spots.map((s, idx) => (
        <group key={idx} position={s.pos} rotation={[0, s.rot, 0]}>
          <mesh position={[0, 1.4, 0]} castShadow>
            <cylinderGeometry args={[0.06, 0.08, 2.8, 8]} />
            <meshStandardMaterial color="#222e30" metalness={0.5} roughness={0.4} />
          </mesh>
          <mesh position={[0, 2.65, 0]} castShadow>
            <boxGeometry args={[0.28, 0.72, 0.24]} />
            <meshStandardMaterial color="#182224" roughness={0.4} />
          </mesh>
          <mesh position={[0, 2.82, 0.13]}>
            <sphereGeometry args={[0.08, 10, 10]} />
            <meshStandardMaterial color="#e34d42" emissive="#ff3b30" emissiveIntensity={s.green ? 0.12 : 2.6} />
          </mesh>
          <mesh position={[0, 2.48, 0.13]}>
            <sphereGeometry args={[0.08, 10, 10]} />
            <meshStandardMaterial color="#58d67a" emissive="#3ce676" emissiveIntensity={s.green ? 2.6 : 0.12} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

// Road network + crosswalks + dynamic Main Corridor congestion heat line.
function UrbanRoadNetwork({ congestion }: { congestion: number }) {
  const zebraOffsets = [-3.6, -2.5, -1.4, -0.3, 0.8, 1.9, 3.0];
  const congestionColor = useMemo(() => {
    const c = new THREE.Color('#2c8c5e');
    const mid = new THREE.Color('#da952b');
    const hot = new THREE.Color('#d1483f');
    if (congestion < 0.5) return c.lerp(mid, congestion * 2);
    return mid.lerp(hot, (congestion - 0.5) * 2);
  }, [congestion]);

  return (
    <group>
      {/* Plinth foundation */}
      <mesh position={[0, -0.55, 0]} receiveShadow>
        <boxGeometry args={[64, 1.0, 48]} />
        <meshStandardMaterial color="#dde5dd" roughness={0.92} />
      </mesh>
      <mesh position={[0, -1.15, 0]}>
        <boxGeometry args={[64.8, 0.35, 48.8]} />
        <meshStandardMaterial color="#18382b" roughness={0.75} />
      </mesh>
      {/* Raised urban sidewalk base */}
      <mesh position={[0, 0.01, 0]} receiveShadow>
        <boxGeometry args={[61.5, 0.14, 45.5]} />
        <meshStandardMaterial color="#cfd8cf" roughness={0.88} />
      </mesh>

      {/* Main East-West Avenue */}
      <mesh position={[0, 0.06, 0.8]} receiveShadow>
        <boxGeometry args={[62, 0.08, 9.2]} />
        <meshStandardMaterial color="#434f53" roughness={0.82} />
      </mesh>
      {/* North-South Cross Avenue */}
      <mesh position={[-0.2, 0.06, 0]} receiveShadow>
        <boxGeometry args={[8.6, 0.08, 46]} />
        <meshStandardMaterial color="#434f53" roughness={0.82} />
      </mesh>
      {/* North Garden Side Lane */}
      <mesh position={[3.0, 0.058, -9.2]} receiveShadow>
        <boxGeometry args={[37, 0.08, 4.4]} />
        <meshStandardMaterial color="#4e5c60" roughness={0.82} />
      </mesh>
      {/* Western Side Connector */}
      <mesh position={[-13.5, 0.058, 3.0]} receiveShadow>
        <boxGeometry args={[4.4, 0.08, 28.8]} />
        <meshStandardMaterial color="#4e5c60" roughness={0.82} />
      </mesh>
      {/* Eastern Side Connector */}
      <mesh position={[19.5, 0.058, 3.0]} receiveShadow>
        <boxGeometry args={[4.4, 0.08, 28.8]} />
        <meshStandardMaterial color="#4e5c60" roughness={0.82} />
      </mesh>
      {/* Southern Commercial Connector */}
      <mesh position={[3.0, 0.058, 15.2]} receiveShadow>
        <boxGeometry args={[37, 0.08, 4.4]} />
        <meshStandardMaterial color="#4e5c60" roughness={0.82} />
      </mesh>

      {/* Main Corridor Live-Analysis Congestion Heat Ribbon */}
      <mesh position={[0, 0.098, 3.8]}>
        <boxGeometry args={[52, 0.02, 0.9]} />
        <meshStandardMaterial
          color={congestionColor}
          emissive={congestionColor}
          emissiveIntensity={0.3 + congestion * 0.9}
          transparent
          opacity={0.22 + congestion * 0.65}
        />
      </mesh>
      <mesh position={[0, 0.098, -2.2]}>
        <boxGeometry args={[52, 0.02, 0.7]} />
        <meshStandardMaterial
          color={congestionColor}
          emissive={congestionColor}
          emissiveIntensity={0.2 + congestion * 0.65}
          transparent
          opacity={0.18 + congestion * 0.55}
        />
      </mesh>

      {/* Zebra crosswalks at Signalized Main Intersection */}
      {zebraOffsets.map((offset, i) => (
        <group key={i}>
          <mesh position={[-5.4, 0.095, offset]}>
            <boxGeometry args={[1.3, 0.02, 0.52]} />
            <meshStandardMaterial color="#eef2ee" roughness={0.6} />
          </mesh>
          <mesh position={[5.0, 0.095, offset]}>
            <boxGeometry args={[1.3, 0.02, 0.52]} />
            <meshStandardMaterial color="#eef2ee" roughness={0.6} />
          </mesh>
          <mesh position={[offset - 0.3, 0.095, -4.6]}>
            <boxGeometry args={[0.52, 0.02, 1.3]} />
            <meshStandardMaterial color="#eef2ee" roughness={0.6} />
          </mesh>
          <mesh position={[offset - 0.3, 0.095, 6.2]}>
            <boxGeometry args={[0.52, 0.02, 1.3]} />
            <meshStandardMaterial color="#eef2ee" roughness={0.6} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

// Parking bays with animated occupancy status & hoverable/clickable interactive markers.
function ParkingZones3D({
  zones,
  parkedComplete,
  selectedZoneId,
  hoveredZoneId,
  showMarkers,
  onSelectZone,
  onHoverZone,
}: {
  zones: EvaluatedCityZone[];
  parkedComplete: boolean;
  selectedZoneId: CityZoneId;
  hoveredZoneId: CityZoneId | null;
  showMarkers: boolean;
  onSelectZone: (id: CityZoneId) => void;
  onHoverZone: (id: CityZoneId | null) => void;
}) {
  return (
    <group>
      {zones.map(zone => {
        const isActive = zone.id === selectedZoneId;
        return (
          <group key={zone.id}>
            {/* Paved parking lot apron */}
            <mesh position={[zone.center3D[0], 0.075, zone.center3D[2]]} receiveShadow>
              <boxGeometry args={[zone.lotSize[0], 0.06, zone.lotSize[1]]} />
              <meshStandardMaterial color="#3c494d" roughness={0.84} />
            </mesh>
            {/* Lot curb trim highlight when selected or recommended */}
            <mesh position={[zone.center3D[0], 0.088, zone.center3D[2]]}>
              <boxGeometry args={[zone.lotSize[0] + 0.25, 0.02, zone.lotSize[1] + 0.25]} />
              <meshStandardMaterial
                color={isActive ? '#c2f48c' : '#566865'}
                emissive={isActive ? '#a8ea70' : '#000000'}
                emissiveIntensity={isActive ? 0.55 : 0}
              />
            </mesh>
            {/* Individual bays + status indicators + parked background cars */}
            {zone.slots.map(slot => {
              const occupied = slot.isHeroTarget ? parkedComplete : slot.defaultOccupied;
              const padColor = occupied ? '#d67841' : slot.isHeroTarget && isActive ? '#b9f282' : '#40a86b';
              return (
                <group key={slot.id} position={[slot.position[0], 0.11, slot.position[2]]} rotation={[0, slot.yaw, 0]}>
                  <mesh rotation={[-Math.PI / 2, 0, 0]}>
                    <planeGeometry args={[1.95, 3.6]} />
                    <meshStandardMaterial
                      color={padColor}
                      emissive={padColor}
                      emissiveIntensity={occupied ? 0.22 : 0.45}
                      transparent
                      opacity={0.78}
                    />
                  </mesh>
                  {/* White bay divider borders */}
                  <mesh position={[-1.02, 0.01, 0]}>
                    <boxGeometry args={[0.07, 0.02, 3.6]} />
                    <meshStandardMaterial color="#e8eee9" />
                  </mesh>
                  <mesh position={[1.02, 0.01, 0]}>
                    <boxGeometry args={[0.07, 0.02, 3.6]} />
                    <meshStandardMaterial color="#e8eee9" />
                  </mesh>
                  {slot.defaultOccupied && !slot.isHeroTarget && (
                    <group position={[0, 0, 0]}>
                      <SedanMesh color={slot.id.startsWith('gl') ? '#566973' : slot.id.startsWith('ma') ? '#c4b89f' : '#73828a'} />
                    </group>
                  )}
                </group>
              );
            })}

            {/* Interactive hoverable/clickable HTML floating marker synced 1:1 with LANE inventory */}
            {showMarkers && (
              <Html
                position={zone.markerPos}
                center
                zIndexRange={[10, 1]}
              >
                <div
                  className={
                    'scene-marker' +
                    (isActive ? ' active' : '') +
                    (zone.isRecommended ? ' recommended' : '')
                  }
                  role="button"
                  tabIndex={0}
                  aria-label={`${zone.name}: ${zone.available} available spaces`}
                  onMouseEnter={() => onHoverZone(zone.id)}
                  onMouseLeave={() => onHoverZone(null)}
                  onClick={event => { event.stopPropagation(); onSelectZone(zone.id); }}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelectZone(zone.id); } }}
                >
                  <span className="scene-pin-letter">P</span>
                  <span className="scene-pin-count">{zone.available}</span>
                  {hoveredZoneId === zone.id && (
                    <div className="scene-marker-popover">
                      <strong>{zone.name}</strong>
                      <span>{zone.available} spaces · {zone.driveMin} min drive · {zone.walkMin} min walk</span>
                    </div>
                  )}
                </div>
              </Html>
            )}
          </group>
        );
      })}
    </group>
  );
}

// Crisp instanced glowing lime route ribbon that draws progressively along any urban street spline.
function NavigationRoute3D({ zoneId, progress }: { zoneId: CityZoneId; progress: number }) {
  const segments = useMemo(() => {
    const spline = zoneRouteSpline(zoneId);
    const pts = spline.samplePoints(46);
    const out: { cx: number; cz: number; len: number; yaw: number }[] = [];
    for (let i = 1; i < pts.length; i++) {
      const [x1, , z1] = pts[i - 1];
      const [x2, , z2] = pts[i];
      const dx = x2 - x1;
      const dz = z2 - z1;
      out.push({
        cx: (x1 + x2) / 2,
        cz: (z1 + z2) / 2,
        len: Math.hypot(dx, dz) + 0.16,
        yaw: Math.atan2(dx, dz),
      });
    }
    return out;
  }, [zoneId]);

  const meshRef = useRef<THREE.InstancedMesh>(null);

  const visibleSegments = progress <= 0.01 ? 0 : Math.max(1, Math.min(segments.length, Math.round(segments.length * progress)));

  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const dummy = new THREE.Object3D();
    segments.forEach((seg, i) => {
      dummy.position.set(seg.cx, 0.22, seg.cz);
      dummy.rotation.set(0, seg.yaw, 0);
      dummy.scale.set(0.66, 0.12, seg.len);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.count = visibleSegments;
    mesh.computeBoundingSphere();
  }, [segments, visibleSegments]);

  if (visibleSegments === 0) return null;

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, segments.length]}
      frustumCulled={false}
    >
      <boxGeometry args={[1, 1, 1]} />
      <meshStandardMaterial
        color="#c2f48c"
        emissive="#98ee4f"
        emissiveIntensity={1.65}
        roughness={0.25}
      />
    </instancedMesh>
  );
}

type AgentSpec = { spline: RoadSpline; initial: number; color: string; baseSpeed: number; corridorAffected: boolean };

// Continuous spline traffic with spacing, intersection clearance, signal deceleration, and real wheel rotation.
function BackgroundTraffic({
  simplified,
  ewGreen,
  congestion,
  paused,
}: {
  simplified: boolean;
  ewGreen: boolean;
  congestion: number;
  paused: boolean;
}) {
  const specs: AgentSpec[] = useMemo(() => {
    const full: AgentSpec[] = [
      { spline: MAIN_EASTBOUND_LOOP, initial: 0.06, color: '#dce3df', baseSpeed: 0.042, corridorAffected: true },
      { spline: MAIN_EASTBOUND_LOOP, initial: 0.30, color: '#51636b', baseSpeed: 0.042, corridorAffected: true },
      { spline: MAIN_EASTBOUND_LOOP, initial: 0.56, color: '#c4b196', baseSpeed: 0.042, corridorAffected: true },
      { spline: MAIN_EASTBOUND_LOOP, initial: 0.80, color: '#39554b', baseSpeed: 0.042, corridorAffected: true },
      { spline: CROSS_AVENUE_LOOP, initial: 0.24, color: '#bf6c50', baseSpeed: 0.036, corridorAffected: false },
      { spline: CROSS_AVENUE_LOOP, initial: 0.74, color: '#7a8a8e', baseSpeed: 0.036, corridorAffected: false },
      { spline: SIDE_DISTRICT_LOOP, initial: 0.16, color: '#e3e8e4', baseSpeed: 0.034, corridorAffected: false },
      { spline: SIDE_DISTRICT_LOOP, initial: 0.60, color: '#5d7369', baseSpeed: 0.034, corridorAffected: false },
    ];
    return simplified ? full.slice(0, 5) : full;
  }, [simplified]);

  const progress = useRef<number[]>(specs.map(s => s.initial));
  const speeds = useRef<number[]>(specs.map(() => 5));
  const agentSpeedRefs = useRef<MutableRefObject<number>[]>(specs.map(() => ({ current: 0 })));
  const groups = useRef<(THREE.Group | null)[]>([]);

  useFrame((_, dt) => {
    if (paused) {
      agentSpeedRefs.current.forEach(r => { r.current = 0; });
      return;
    }
    const stepDt = Math.min(dt, 0.05);
    const inIntersectionBox = (pos: [number, number, number]) =>
      pos[0] > -6.0 && pos[0] < 5.6 && pos[2] > -4.6 && pos[2] < 6.4;

    const ewBusy = specs.some((s, i) => s.spline === MAIN_EASTBOUND_LOOP && inIntersectionBox(s.spline.sampleByArc(progress.current[i]).position));
    const nsBusy = specs.some((s, i) => s.spline === CROSS_AVENUE_LOOP && inIntersectionBox(s.spline.sampleByArc(progress.current[i]).position));

    specs.forEach((spec, idx) => {
      const grp = groups.current[idx];
      if (!grp) return;

      let fraction = progress.current[idx];
      const pose = spec.spline.sampleByArc(fraction);

      const approachingEWStop = spec.spline === MAIN_EASTBOUND_LOOP && (!ewGreen || nsBusy) && (
        (pose.position[2] > 0 && pose.position[0] > -10.5 && pose.position[0] < -5.8) ||
        (pose.position[2] < 0 && pose.position[0] < 10.5 && pose.position[0] > 5.4)
      );
      const approachingNSStop = spec.spline === CROSS_AVENUE_LOOP && (ewGreen || ewBusy) && (
        (pose.position[0] < 0 && pose.position[2] > -10.5 && pose.position[2] < -4.8) ||
        (pose.position[0] > 0 && pose.position[2] < 11.5 && pose.position[2] > 6.2)
      );

      let factor = spec.corridorAffected ? Math.max(0.24, 1 - congestion * 0.75) : 1;
      if (approachingEWStop || approachingNSStop) factor = 0;

      // Enforce clean longitudinal spacing with peer vehicles on same spline.
      for (let j = 0; j < specs.length; j++) {
        if (j === idx || specs[j].spline !== spec.spline) continue;
        const gap = ((progress.current[j] - fraction) + 1) % 1;
        if (gap > 0 && gap < 0.13) factor = 0;
      }

      const targetRate = spec.baseSpeed * factor;
      const nextRate = THREE.MathUtils.lerp(speeds.current[idx] / 120, targetRate, factor === 0 ? 0.25 : 0.12);
      const safeRate = nextRate < 0.001 ? 0 : nextRate;
      fraction = (fraction + safeRate * stepDt) % 1;
      progress.current[idx] = fraction;
      speeds.current[idx] = safeRate * 120;
      agentSpeedRefs.current[idx].current = safeRate * 130;

      const updated = spec.spline.sampleByArc(fraction);
      grp.position.set(updated.position[0], updated.position[1], updated.position[2]);
      grp.rotation.y = updated.yaw;
    });
  });

  return (
    <group>
      {specs.map((spec, idx) => (
        <group
          key={idx}
          ref={el => { groups.current[idx] = el; }}
          position={spec.spline.sampleByArc(spec.initial).position}
        >
          <SedanMesh color={spec.color} speedRef={agentSpeedRefs.current[idx]} />
        </group>
      ))}
    </group>
  );
}

// Smooth damped camera rig responding to story scenes, mouse parallax, and user zone selection.
function CameraRig({
  sceneId,
  storyTimeRef,
  focusedZonePos,
  paused,
  simplified,
}: {
  sceneId: HeroSceneId;
  storyTimeRef: MutableRefObject<number>;
  focusedZonePos: [number, number, number] | null;
  paused: boolean;
  simplified: boolean;
}) {
  const { camera, pointer } = useThree();
  const desiredPos = useRef(new THREE.Vector3(6, 23, 30));
  const desiredLook = useRef(new THREE.Vector3(0, 0, -1));
  const currentLook = useRef(new THREE.Vector3(0, 0, -1));

  useFrame((_, dt) => {
    const step = Math.min(dt, 0.05);
    const live = getStorySnapshot(storyTimeRef.current);
    const heroPos = live.heroPose.position;
    if (focusedZonePos) {
      desiredPos.current.set(focusedZonePos[0] + 5, 16.5, focusedZonePos[2] + 15.5);
      desiredLook.current.set(focusedZonePos[0], 0.4, focusedZonePos[2]);
    } else if (sceneId === 'explore') {
      desiredPos.current.set(1.5, simplified ? 32 : 28.5, simplified ? 31 : 28);
      desiredLook.current.set(0.2, 0, -1);
    } else if (sceneId === 'analyze' || sceneId === 'recommend') {
      desiredPos.current.set(0.5, simplified ? 32 : 28.5, simplified ? 30 : 28);
      desiredLook.current.set(0.2, 0.2, -2.0);
    } else if (sceneId === 'navigate') {
      desiredPos.current.set(heroPos[0] - 8.5, 13.8, heroPos[2] + 16.5);
      desiredLook.current.set(heroPos[0] + 2.5, 0.5, heroPos[2] - 2.5);
    } else if (sceneId === 'park') {
      desiredPos.current.set(12.2, 10.6, -1.5);
      desiredLook.current.set(12.5, 0.4, -12.0);
    } else {
      desiredPos.current.set(14.8, 11.4, -2.0);
      desiredLook.current.set(12.2, 0.6, -12.2);
    }

    const parallaxX = paused ? 0 : pointer.x * 1.6;
    const parallaxY = paused ? 0 : pointer.y * 0.9;

    camera.position.x = THREE.MathUtils.damp(camera.position.x, desiredPos.current.x + parallaxX, 2.8, step);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, desiredPos.current.y + parallaxY, 2.8, step);
    camera.position.z = THREE.MathUtils.damp(camera.position.z, desiredPos.current.z, 2.8, step);

    currentLook.current.x = THREE.MathUtils.damp(currentLook.current.x, desiredLook.current.x, 3.2, step);
    currentLook.current.y = THREE.MathUtils.damp(currentLook.current.y, desiredLook.current.y, 3.2, step);
    currentLook.current.z = THREE.MathUtils.damp(currentLook.current.z, desiredLook.current.z, 3.2, step);
    camera.lookAt(currentLook.current);
  });

  return null;
}

function HeroVehicleAnimated({ snapshot, storyTimeRef, paused }: { snapshot: StorySnapshot; storyTimeRef: MutableRefObject<number>; paused: boolean }) {
  const ref = useRef<THREE.Group>(null);
  const prevYaw = useRef(snapshot.heroPose.yaw);
  const steerRef = useRef(0);
  const speedRef = useRef(0);

  useFrame((_, dt) => {
    const grp = ref.current;
    if (!grp) return;
    const step = Math.min(dt, 0.05);
    const live = getStorySnapshot(storyTimeRef.current);
    const [x, y, z] = live.heroPose.position;
    grp.position.x = THREE.MathUtils.damp(grp.position.x, x, 12, step);
    grp.position.y = y;
    grp.position.z = THREE.MathUtils.damp(grp.position.z, z, 12, step);
    const diff = Math.atan2(Math.sin(live.heroPose.yaw - grp.rotation.y), Math.cos(live.heroPose.yaw - grp.rotation.y));
    grp.rotation.y += diff * Math.min(1, step * 9);
    const dYaw = live.heroPose.yaw - prevYaw.current;
    prevYaw.current = live.heroPose.yaw;
    steerRef.current = THREE.MathUtils.clamp(dYaw * 6, -0.42, 0.42);
    speedRef.current = paused ? 0 : live.heroPose.speed;
  });

  return (
    <group ref={ref} position={snapshot.heroPose.position}>
      <SedanMesh
        color="#eef4ef"
        hero
        braking={snapshot.heroBrakeLights}
        steerRef={steerRef}
        speedRef={speedRef}
        showBeacon={snapshot.stage.id === 'session'}
      />
    </group>
  );
}

export function LaneCityScene({
  snapshot,
  storyTimeRef,
  activeRouteZone,
  selectedZoneId,
  hoveredZoneId,
  focusedZone,
  paused,
  simplified,
  visible,
  onSelectZone,
  onHoverZone,
  fallback,
}: {
  snapshot: StorySnapshot;
  storyTimeRef: MutableRefObject<number>;
  activeRouteZone: CityZoneId;
  selectedZoneId: CityZoneId;
  hoveredZoneId: CityZoneId | null;
  focusedZone: CityZoneId | null;
  paused: boolean;
  simplified: boolean;
  visible: boolean;
  onSelectZone: (id: CityZoneId) => void;
  onHoverZone: (id: CityZoneId | null) => void;
  fallback: ReactNode;
}) {
  const [ewGreen, setEwGreen] = useState(true);
  const [glProfile] = useState(() => detectWebGLProfile());
  const lowPower = simplified || glProfile.software;

  useEffect(() => {
    if (paused) return;
    const id = window.setInterval(() => setEwGreen(prev => !prev), 6500);
    return () => clearInterval(id);
  }, [paused]);

  if (!glProfile.available) return <>{fallback}</>;

  const focusSpec = focusedZone ? snapshot.zones.find(z => z.id === focusedZone) : undefined;
  const routeProgress =
    focusedZone && focusedZone !== snapshot.recommendedZone.id
      ? 1
      : snapshot.routeReveal > 0
        ? snapshot.routeReveal
        : focusedZone ? 1 : 0;

  return (
    <CanvasBoundary fallback={fallback}>
      <Canvas
        shadows={!lowPower}
        dpr={lowPower ? 1 : [1, 2]}
        frameloop={visible ? 'always' : 'demand'}
        camera={{ position: [6, 23, 29], fov: 39, near: 0.5, far: 160 }}
        gl={{ antialias: !lowPower, powerPreference: 'high-performance' }}
      >
        <color attach="background" args={['#eef3ee']} />
        <fog attach="fog" args={['#eef3ee', 42, 85]} />

        <hemisphereLight args={['#f8fcf7', '#2f5443', 1.15]} />
        <directionalLight
          position={[22, 34, 18]}
          intensity={1.65}
          color="#fff7ea"
          castShadow={!lowPower}
          shadow-mapSize={[1024, 1024]}
          shadow-camera-near={5}
          shadow-camera-far={95}
          shadow-camera-left={-30}
          shadow-camera-right={30}
          shadow-camera-top={26}
          shadow-camera-bottom={-26}
          shadow-bias={-0.0005}
        />
        <directionalLight position={[-18, 14, -20]} intensity={0.45} color="#b7dec0" />

        <CameraRig
          sceneId={snapshot.stage.id}
          storyTimeRef={storyTimeRef}
          focusedZonePos={focusSpec ? focusSpec.center3D : null}
          paused={paused}
          simplified={simplified}
        />

        <UrbanRoadNetwork congestion={snapshot.congestionLevel} />
        <InstancedUrbanDetails simplified={simplified} />
        <TrafficSignals ewGreen={ewGreen} />

        {CITY_BUILDINGS.map(b => <ArchitecturalBuilding key={b.id} spec={b} />)}

        <ParkingZones3D
          zones={snapshot.zones}
          parkedComplete={snapshot.parkedComplete}
          selectedZoneId={selectedZoneId}
          hoveredZoneId={hoveredZoneId}
          showMarkers={snapshot.time >= 0.4}
          onSelectZone={onSelectZone}
          onHoverZone={onHoverZone}
        />

        <Suspense fallback={null}>
          <NavigationRoute3D zoneId={activeRouteZone} progress={routeProgress} />
        </Suspense>

        <HeroVehicleAnimated snapshot={snapshot} storyTimeRef={storyTimeRef} paused={paused} />
        <BackgroundTraffic
          simplified={simplified}
          ewGreen={ewGreen}
          congestion={snapshot.congestionLevel}
          paused={paused}
        />
      </Canvas>
    </CanvasBoundary>
  );
}
