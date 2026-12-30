import { Capacitor } from '@capacitor/core';
import { RoutePoint, Vehicle, OverspeedEvent } from '../types';
import {
  determineRoadSpeedLimit,
  getCachedRoadSpeed,
  getRealRoadSpeedLimit,
  RoadSpeedInfo,
} from '../lib/geocoding';

// Tolerância de ruído GPS antes de classificar como excesso real na via (km/h)
const SPEED_TOLERANCE_KMH = 3;
// Lacuna máxima sem sinal para ainda considerar motor ligado em marcha lenta (10 min)
const MAX_IDLE_GAP_MS = 10 * 60 * 1000;
// Lacuna máxima entre pacotes consecutivos para consideração de condução contínua (3 min)
const MAX_MOVING_GAP_MS = 3 * 60 * 1000;
// Cooldown para evitar dupla contagem da mesma manobra física
const TURN_COOLDOWN_MS = 12000;
const ACCEL_COOLDOWN_MS = 10000;
const BRAKE_COOLDOWN_MS = 10000;
// Tempo de retorno abaixo do limite para encerrar um episódio contínuo de excesso (15s)
const OVERSPEED_RESET_MS = 15000;

const ROAD_SEGMENT_CACHE_KEY = 'gkd_road_segment_speed_cache_v1';
const segmentSpeedCache: Record<string, RoadSpeedInfo> = {};

try {
  const saved = localStorage.getItem(ROAD_SEGMENT_CACHE_KEY);
  if (saved) {
    Object.assign(segmentSpeedCache, JSON.parse(saved));
  }
} catch {
  // ignore
}

function persistSegmentCache() {
  try {
    // Limita o cache a ~2500 segmentos para não estourar quota do localStorage
    const keys = Object.keys(segmentSpeedCache);
    if (keys.length > 2500) {
      for (const k of keys.slice(0, keys.length - 2000)) {
        delete segmentSpeedCache[k];
      }
    }
    localStorage.setItem(ROAD_SEGMENT_CACHE_KEY, JSON.stringify(segmentSpeedCache));
  } catch {
    // ignore
  }
}

export function getSegmentKey(lat: number, lng: number): string {
  // ~110m x ~110m célula espacial para agrupar pontos da mesma via
  return `${lat.toFixed(3)},${lng.toFixed(3)}`;
}

export function parseTelemetryTimestamp(ts?: string | number): number {
  if (!ts) return 0;
  const num = typeof ts === 'string' ? Number(ts) : ts;
  if (!num || isNaN(num)) return 0;
  return num < 10000000000 ? num * 1000 : num;
}

export function calculateHaversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  if (!lat1 || !lng1 || !lat2 || !lng2) return 0;
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const dist = R * c;
  // Ignora saltos irreais de GPS (> 500 km em um único par)
  return dist < 500 ? dist : 0;
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  return calculateHaversineKm(lat1, lng1, lat2, lng2) * 1000;
}

function applyVehicleTypeCap(info: RoadSpeedInfo, vehicleType?: string): RoadSpeedInfo {
  if ((vehicleType === 'truck' || vehicleType === 'bus') && info.speedLimit > 90) {
    return {
      ...info,
      speedLimit: 90,
      roadType: `${info.roadType} [Pesados 90 km/h]`,
    };
  }
  return info;
}

function getRoadClassPriority(highwayTag?: string): number {
  switch ((highwayTag || '').toLowerCase()) {
    case 'motorway':
    case 'motorway_link':
      return 5;
    case 'trunk':
    case 'trunk_link':
      return 4;
    case 'primary':
    case 'primary_link':
      return 3;
    case 'secondary':
    case 'secondary_link':
      return 2;
    case 'tertiary':
    case 'tertiary_link':
      return 1;
    default:
      return 0;
  }
}

interface OverpassWay {
  id: number;
  tags?: {
    highway?: string;
    name?: string;
    maxspeed?: string;
    ref?: string;
  };
  geometry?: Array<{ lat: number; lon: number }>;
}

/**
 * Consulta em lote os limites reais de velocidade das vias no OpenStreetMap (Overpass API)
 * para um conjunto de coordenadas candidatas.
 * Somente executa no APK nativo (Preview web permanece 100% offline).
 */
async function fetchOverpassBatchRoadLimits(
  coords: Array<{ key: string; lat: number; lng: number; maxObservedSpeed: number }>,
  vehicleType?: string
): Promise<void> {
  if (!Capacitor.isNativePlatform() || coords.length === 0) return;

  const CHUNK_SIZE = 18;
  for (let i = 0; i < coords.length; i += CHUNK_SIZE) {
    const chunk = coords.slice(i, i + CHUNK_SIZE);
    const clauses = chunk
      .map((c) => `way(around:45,${c.lat.toFixed(5)},${c.lng.toFixed(5)})["highway"];`)
      .join('\n');
    const query = `[out:json][timeout:12];(\n${clauses}\n);out tags geom;`;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 14000);
      const res = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!res.ok) continue;
      const data = await res.json();
      const ways: OverpassWay[] = Array.isArray(data?.elements) ? data.elements : [];
      if (ways.length === 0) continue;

      for (const target of chunk) {
        let bestWay: OverpassWay | null = null;
        let bestScore = Infinity;

        for (const way of ways) {
          if (!way.tags?.highway || !way.geometry || way.geometry.length === 0) continue;
          // Ignora calçadas, ciclovias e caminhos de pedestre
          const hw = way.tags.highway.toLowerCase();
          if (['footway', 'cycleway', 'path', 'steps', 'track', 'pedestrian', 'bridleway'].includes(hw)) {
            continue;
          }

          let minDistM = Infinity;
          for (const node of way.geometry) {
            const d = haversineMeters(target.lat, target.lng, node.lat, node.lon);
            if (d < minDistM) minDistM = d;
          }

          if (minDistM > 55) continue;

          // Se o veículo estava em alta velocidade (>= 65 km/h), dá pequena vantagem a rodovias/expressas
          // caso exista uma rua marginal/viaduto quase à mesma distância
          const priorityBonus =
            target.maxObservedSpeed >= 65 ? getRoadClassPriority(hw) * 3.5 : getRoadClassPriority(hw) * 0.5;
          const score = minDistM - priorityBonus;

          if (score < bestScore) {
            bestScore = score;
            bestWay = way;
          }
        }

        if (bestWay && bestWay.tags) {
          const roadName = bestWay.tags.name || bestWay.tags.ref || '';
          const speedInfo = determineRoadSpeedLimit(
            roadName,
            bestWay.tags.highway,
            bestWay.tags.maxspeed,
            vehicleType
          );
          // Guarda o valor base sem o cap de caminhão/ônibus para servir qualquer veículo
          const rawInfo = determineRoadSpeedLimit(roadName, bestWay.tags.highway, bestWay.tags.maxspeed);
          segmentSpeedCache[target.key] = rawInfo;
          void speedInfo;
        }
      }
      persistSegmentCache();
    } catch {
      // Falha silenciosa — tentará fallback de cache/Nominatim
    }
  }
}

export interface CachedVehicleHistoryMetrics {
  vehicleId: string;
  trackerNumber: string;
  distanceKm: number;
  movingTimeMs: number;
  idleTimeMs: number;
  stoppedTimeMs: number;
  harshBrakingCount: number;
  sharpTurnsCount: number;
  harshAccelCount: number;
  overspeedCount: number;
  unverifiedHighSpeedCount: number;
  ecoScore: number | null;
  pointsCount: number;
  periodLabel: string;
  fromMs: number;
  toMs: number;
  isPartialPeriod?: boolean;
  roadSpeedVerified?: boolean;
  updatedAt: number;
}

const VEHICLE_HISTORY_CACHE_KEY = 'gkd_vehicle_history_metrics_v1';

export function saveVehicleHistoryMetricsCache(metrics: CachedVehicleHistoryMetrics): void {
  try {
    const raw = localStorage.getItem(VEHICLE_HISTORY_CACHE_KEY);
    const map: Record<string, CachedVehicleHistoryMetrics> = raw ? JSON.parse(raw) : {};
    if (metrics.vehicleId) {
      map[`id:${metrics.vehicleId}`] = metrics;
    }
    if (metrics.trackerNumber) {
      map[`imei:${String(metrics.trackerNumber).trim()}`] = metrics;
    }
    localStorage.setItem(VEHICLE_HISTORY_CACHE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function getVehicleHistoryMetricsCache(
  vehicleId?: string,
  trackerNumber?: string
): CachedVehicleHistoryMetrics | null {
  try {
    const raw = localStorage.getItem(VEHICLE_HISTORY_CACHE_KEY);
    if (!raw) return null;
    const map: Record<string, CachedVehicleHistoryMetrics> = JSON.parse(raw);
    const byId = vehicleId ? map[`id:${vehicleId}`] : undefined;
    const byImei = trackerNumber ? map[`imei:${String(trackerNumber).trim()}`] : undefined;
    if (byId && byImei) return byId.updatedAt >= byImei.updatedAt ? byId : byImei;
    return byId || byImei || null;
  } catch {
    return null;
  }
}

/**
 * Resolve os limites reais de velocidade das vias (OpenStreetMap `maxspeed` / classificação CTB)
 * para pontos com velocidade >= 35 km/h em um histórico.
 */
export async function resolveRoadSpeedLimitsForPoints(
  points: RoutePoint[],
  vehicleType?: string,
  options?: { maxCells?: number; maxNominatimFallback?: number }
): Promise<Map<string, RoadSpeedInfo>> {
  const result = new Map<string, RoadSpeedInfo>();
  if (!points || points.length === 0) return result;

  const maxCells = options?.maxCells ?? 72;
  const maxNominatimFallback = options?.maxNominatimFallback ?? 6;

  // Identifica apenas células espaciais onde houve velocidade relevante (>= 34 km/h)
  const candidates = new Map<string, { key: string; lat: number; lng: number; maxObservedSpeed: number }>();

  for (const pt of points) {
    const speed = Number(pt.speed || 0);
    if (speed < 34 || !pt.lat || !pt.lng) continue;

    const segKey = getSegmentKey(pt.lat, pt.lng);
    if (result.has(segKey)) continue;

    // 1. Cache de segmento persistente
    const cachedSeg = segmentSpeedCache[segKey];
    if (cachedSeg) {
      result.set(segKey, applyVehicleTypeCap(cachedSeg, vehicleType));
      continue;
    }

    // 2. Cache de geocodificação fina já existente
    const cachedFine = getCachedRoadSpeed(pt.lat, pt.lng, vehicleType);
    if (cachedFine) {
      result.set(segKey, cachedFine);
      continue;
    }

    const existing = candidates.get(segKey);
    if (!existing) {
      candidates.set(segKey, { key: segKey, lat: pt.lat, lng: pt.lng, maxObservedSpeed: speed });
    } else if (speed > existing.maxObservedSpeed) {
      existing.maxObservedSpeed = speed;
    }
  }

  // Consulta nuvem OpenStreetMap APENAS no APK nativo (Preview web fica 100% offline)
  if (Capacitor.isNativePlatform() && candidates.size > 0) {
    // Prioriza pontos com maiores velocidades
    const prioritized = Array.from(candidates.values())
      .sort((a, b) => b.maxObservedSpeed - a.maxObservedSpeed)
      .slice(0, maxCells);

    await fetchOverpassBatchRoadLimits(prioritized, vehicleType);

    for (const c of prioritized) {
      const updated = segmentSpeedCache[c.key];
      if (updated) {
        result.set(c.key, applyVehicleTypeCap(updated, vehicleType));
      }
    }

    // Fallback leve via Nominatim apenas para os pontos de maior velocidade ainda não resolvidos
    const stillMissing = prioritized.filter((c) => !result.has(c.key)).slice(0, maxNominatimFallback);
    for (const c of stillMissing) {
      try {
        const info = await getRealRoadSpeedLimit(c.lat, c.lng, vehicleType);
        if (info && info.roadName && info.roadName !== 'GPS Desconhecido' && info.roadName !== 'Via Urbana') {
          segmentSpeedCache[c.key] = { ...info };
          result.set(c.key, info);
        }
      } catch {
        // ignore
      }
    }
    persistSegmentCache();
  }

  return result;
}

export interface TelemetryAnalysisResult {
  distanceKm: number;
  movingTimeMs: number;
  idleTimeMs: number;
  stoppedTimeMs: number;
  maxSpeed: number;
  avgSpeed: number;
  sharpTurnsCount: number;
  harshAccelCount: number;
  harshBrakingCount: number;
  overspeedCount: number;
  overspeedEvents: OverspeedEvent[];
  verifiedSpeedPointsCount: number;
  unverifiedHighSpeedCount: number;
  microStopsCount: number;
  firstStartTime?: string;
  lastStopTime?: string;
  minBatteryVoltage?: number;
  maxBatteryVoltage?: number;
  avgBatteryVoltage?: number;
  batteryDrainMinutes: number;
  batteryDrainAlert: boolean;
  batteryHealthStatus: 'Excelente' | 'Normal' | 'Atenção' | 'Crítica';
  avgSatellites?: number;
  minSatellites?: number;
  minAltitude?: number;
  maxAltitude?: number;
  gpsSignalFidelity: number;
  fuelConsumedLiters: number;
  ecoScore: number | null;
}

export function computeEcoScore(
  distanceKm: number,
  harshBraking: number,
  sharpTurns: number,
  harshAccel: number,
  overspeed: number,
  totalPoints: number
): number | null {
  if (totalPoints === 0 || (distanceKm < 0.2 && harshBraking === 0 && sharpTurns === 0 && harshAccel === 0 && overspeed === 0)) {
    return null;
  }
  const kmFactor = Math.max(1, distanceKm / 100);
  const weightedEvents = harshBraking * 8 + sharpTurns * 5 + harshAccel * 3 + overspeed * 10;
  const penalty = Math.round(weightedEvents / kmFactor);
  return Math.max(0, Math.min(100, 100 - penalty));
}

export interface AnalyzeRouteOptions {
  vehicle: Vehicle;
  points: RoutePoint[];
  fromTsMs?: number;
  toTsMs?: number;
  deepScanMode?: boolean;
  roadSpeedMap?: Map<string, RoadSpeedInfo>;
}

/**
 * Motor unificado e real de análise telemétrica usado tanto no Histórico quanto no Eco-Driving (30 dias).
 * - Agrupa excessos de velocidade contínuos em eventos reais (1 trecho = 1 evento).
 * - Usa o limite REAL da via (OpenStreetMap `maxspeed` / CTB) quando `smartSpeedMode !== false`.
 * - Não fabrica excesso de velocidade quando o limite da via é desconhecido.
 * - Não infla tempo ocioso com lacunas longas sem sinal nem bordas do período.
 */
export function analyzeRouteTelemetry(opts: AnalyzeRouteOptions): TelemetryAnalysisResult {
  const { vehicle, points, fromTsMs, toTsMs, deepScanMode = false, roadSpeedMap } = opts;

  const sorted = [...points]
    .filter((p) => p && typeof p.lat === 'number' && typeof p.lng === 'number')
    .sort((a, b) => parseTelemetryTimestamp(a.timestamp) - parseTelemetryTimestamp(b.timestamp));

  if (sorted.length === 0) {
    return {
      distanceKm: 0,
      movingTimeMs: 0,
      idleTimeMs: 0,
      stoppedTimeMs: 0,
      maxSpeed: 0,
      avgSpeed: 0,
      sharpTurnsCount: 0,
      harshAccelCount: 0,
      harshBrakingCount: 0,
      overspeedCount: 0,
      overspeedEvents: [],
      verifiedSpeedPointsCount: 0,
      unverifiedHighSpeedCount: 0,
      microStopsCount: 0,
      batteryDrainMinutes: 0,
      batteryDrainAlert: false,
      batteryHealthStatus: 'Normal',
      gpsSignalFidelity: 0,
      fuelConsumedLiters: 0,
      ecoScore: null,
    };
  }

  const sensitivity = vehicle.settings?.sensitivity || 'medium';
  const configAngle = vehicle.settings?.turningAngle ?? 45;
  const isSmartRoadMode = vehicle.settings?.smartSpeedMode !== false;
  const manualSpeedLimit = vehicle.settings?.speedLimit && vehicle.settings.speedLimit > 0 ? vehicle.settings.speedLimit : null;

  let baseMinTurnAngle = configAngle;
  let baseMinTurnSpeed = 32;
  let baseMinDrop = 18;
  let baseMinAccelGain = 16;

  if (sensitivity === 'high') {
    baseMinTurnAngle = Math.max(20, configAngle - 15);
    baseMinTurnSpeed = 24;
    baseMinDrop = 10;
    baseMinAccelGain = 10;
  } else if (sensitivity === 'low') {
    baseMinTurnAngle = configAngle + 15;
    baseMinTurnSpeed = 40;
    baseMinDrop = 24;
    baseMinAccelGain = 22;
  }

  const minTurnAngle = deepScanMode ? Math.max(15, baseMinTurnAngle - 10) : baseMinTurnAngle;
  const minTurnSpeed = deepScanMode ? Math.max(15, baseMinTurnSpeed - 8) : baseMinTurnSpeed;
  const minAccelGain = deepScanMode ? Math.max(8, baseMinAccelGain - 6) : baseMinAccelGain;
  const minAccelRate = deepScanMode ? 3.5 : 4.5;
  const minDrop = deepScanMode ? Math.max(8, baseMinDrop - 6) : baseMinDrop;
  const minDecelRate = deepScanMode ? 5.0 : 6.5;

  let dist = 0;
  let movingTimeMs = 0;
  let idleTimeMs = 0;
  let stoppedTimeMs = 0;
  let maxSpeed = 0;
  let speedSum = 0;
  let speedCount = 0;

  let harshBrakingCount = 0;
  let sharpTurnsCount = 0;
  let harshAccelCount = 0;
  let microStopsCount = 0;
  let preciseFidelityCount = 0;

  let lastHarshBrakeTs = 0;
  let lastSharpTurnTs = 0;
  let lastHarshAccelTs = 0;

  const overspeedEvents: OverspeedEvent[] = [];
  let activeOverspeed: {
    startTs: number;
    lastOverTs: number;
    maxSpeed: number;
    roadLimit: number;
    roadName: string;
    lat: number;
    lng: number;
  } | null = null;
  let verifiedSpeedPointsCount = 0;
  let unverifiedHighSpeedCount = 0;

  let firstStartTime: string | undefined;
  let lastStopTime: string | undefined;

  let satSum = 0;
  let satCount = 0;
  let minSat = 999;
  let minAlt = 99999;
  let maxAlt = -99999;
  let minBatVolt = 999;
  let maxBatVolt = 0;
  let batVoltSum = 0;
  let batVoltCount = 0;
  let batteryDrainMinutes = 0;

  const firstPtTs = parseTelemetryTimestamp(sorted[0].timestamp);
  const lastPtTs = parseTelemetryTimestamp(sorted[sorted.length - 1].timestamp);

  // Lacunas de borda (antes do 1º pacote e depois do último): não sabemos se o motor estava ligado,
  // então contabiliza sempre como Desligado/Sem registro (nunca infla tempo ocioso!)
  if (fromTsMs && firstPtTs > fromTsMs) {
    stoppedTimeMs += firstPtTs - fromTsMs;
  }

  for (let i = 0; i < sorted.length; i++) {
    const pt = sorted[i];
    const ts = parseTelemetryTimestamp(pt.timestamp);
    const speed = Math.max(0, Number(pt.speed || 0));

    // Bateria
    const volt = pt.batteryVoltage;
    if (typeof volt === 'number' && volt >= 8 && volt <= 32) {
      if (volt < minBatVolt) minBatVolt = volt;
      if (volt > maxBatVolt) maxBatVolt = volt;
      batVoltSum += volt;
      batVoltCount++;
    }

    // Satélites & fidelidade
    if (typeof pt.satellites === 'number' && pt.satellites > 0 && pt.satellites <= 40) {
      satSum += pt.satellites;
      satCount++;
      if (pt.satellites < minSat) minSat = pt.satellites;
    }
    if ((pt.hdop ?? 1) <= 1.5 && (pt.satellites ?? 0) >= 8) {
      preciseFidelityCount++;
    }

    // Altitude
    if (typeof pt.altitude === 'number' && pt.altitude > -500 && pt.altitude < 9000) {
      if (pt.altitude < minAlt) minAlt = pt.altitude;
      if (pt.altitude > maxAlt) maxAlt = pt.altitude;
    }

    if (speed > maxSpeed && speed < 220) maxSpeed = speed;

    // Verificação REAL de excesso de velocidade na via atual (por episódio contínuo)
    let limitForPoint: number | null = null;
    let roadNameForPoint = '';

    if (isSmartRoadMode) {
      const segKey = getSegmentKey(pt.lat, pt.lng);
      const info =
        roadSpeedMap?.get(segKey) ||
        (segmentSpeedCache[segKey] ? applyVehicleTypeCap(segmentSpeedCache[segKey], vehicle.iconType) : null) ||
        getCachedRoadSpeed(pt.lat, pt.lng, vehicle.iconType);

      if (info && info.speedLimit > 0) {
        limitForPoint = info.speedLimit;
        roadNameForPoint = info.roadName || info.roadType || 'Via identificada';
      } else if (manualSpeedLimit && !Capacitor.isNativePlatform()) {
        // Sem consulta OSM no preview offline, só avalia contra limite manual se houver
        limitForPoint = null;
      }
    } else if (manualSpeedLimit) {
      limitForPoint = manualSpeedLimit;
      roadNameForPoint = `Limite configurado (${manualSpeedLimit} km/h)`;
    }

    if (speed >= 34) {
      if (limitForPoint !== null) {
        verifiedSpeedPointsCount++;
        if (speed > limitForPoint + SPEED_TOLERANCE_KMH) {
          if (!activeOverspeed) {
            activeOverspeed = {
              startTs: ts,
              lastOverTs: ts,
              maxSpeed: speed,
              roadLimit: limitForPoint,
              roadName: roadNameForPoint,
              lat: pt.lat,
              lng: pt.lng,
            };
          } else {
            // Atualiza pico do episódio contínuo
            activeOverspeed.lastOverTs = ts;
            if (speed > activeOverspeed.maxSpeed) {
              activeOverspeed.maxSpeed = speed;
              activeOverspeed.roadLimit = limitForPoint;
              activeOverspeed.roadName = roadNameForPoint;
              activeOverspeed.lat = pt.lat;
              activeOverspeed.lng = pt.lng;
            }
          }
        } else if (activeOverspeed && ts - activeOverspeed.lastOverTs >= OVERSPEED_RESET_MS) {
          overspeedEvents.push({
            startTs: activeOverspeed.startTs,
            endTs: activeOverspeed.lastOverTs,
            durationSec: Math.max(0, Math.round((activeOverspeed.lastOverTs - activeOverspeed.startTs) / 1000)),
            maxSpeed: Math.round(activeOverspeed.maxSpeed),
            roadLimit: activeOverspeed.roadLimit,
            roadName: activeOverspeed.roadName,
            lat: activeOverspeed.lat,
            lng: activeOverspeed.lng,
          });
          activeOverspeed = null;
        }
      } else {
        unverifiedHighSpeedCount++;
        // Se perdeu info da via e já passou tempo suficiente, fecha episódio anterior
        if (activeOverspeed && ts - activeOverspeed.lastOverTs >= OVERSPEED_RESET_MS) {
          overspeedEvents.push({
            startTs: activeOverspeed.startTs,
            endTs: activeOverspeed.lastOverTs,
            durationSec: Math.max(0, Math.round((activeOverspeed.lastOverTs - activeOverspeed.startTs) / 1000)),
            maxSpeed: Math.round(activeOverspeed.maxSpeed),
            roadLimit: activeOverspeed.roadLimit,
            roadName: activeOverspeed.roadName,
            lat: activeOverspeed.lat,
            lng: activeOverspeed.lng,
          });
          activeOverspeed = null;
        }
      }
    } else if (activeOverspeed && ts - activeOverspeed.lastOverTs >= OVERSPEED_RESET_MS) {
      overspeedEvents.push({
        startTs: activeOverspeed.startTs,
        endTs: activeOverspeed.lastOverTs,
        durationSec: Math.max(0, Math.round((activeOverspeed.lastOverTs - activeOverspeed.startTs) / 1000)),
        maxSpeed: Math.round(activeOverspeed.maxSpeed),
        roadLimit: activeOverspeed.roadLimit,
        roadName: activeOverspeed.roadName,
        lat: activeOverspeed.lat,
        lng: activeOverspeed.lng,
      });
      activeOverspeed = null;
    }

    if (i === 0) continue;

    const p1 = sorted[i - 1];
    const p2 = pt;
    const t1 = parseTelemetryTimestamp(p1.timestamp);
    const t2 = ts;
    const diffMs = Math.max(0, t2 - t1);
    const diffSec = diffMs / 1000;

    // Dreno de bateria
    if (p1.ignition && (p1.speed || 0) <= 2 && p1.batteryVoltage && p1.batteryVoltage < 12.6) {
      if (diffMs > 0 && diffMs < 60 * 60 * 1000) {
        batteryDrainMinutes += Math.round(diffMs / 60000);
      }
    }

    const segDist = calculateHaversineKm(p1.lat, p1.lng, p2.lat, p2.lng);
    const s1 = Math.max(0, Number(p1.speed || 0));
    const s2 = speed;
    const effectiveSpeed = diffSec > 0 ? segDist / (diffSec / 3600) : 0;

    const isRealMovement =
      (s1 >= 3.0 || s2 >= 3.0 || effectiveSpeed >= 3.0) &&
      (segDist >= 0.015 || effectiveSpeed >= 2.0) &&
      effectiveSpeed < 220;

    if (isRealMovement) {
      dist += segDist;
      speedSum += s2;
      speedCount++;

      if (diffMs <= MAX_MOVING_GAP_MS) {
        movingTimeMs += diffMs;
      } else {
        // Lacuna longa entre pacotes: estima apenas o tempo compatível de deslocamento
        const avgTravelSpeed = Math.max(s1, s2, effectiveSpeed, 20);
        const estTravelMs = Math.min(diffMs, Math.max(10000, Math.round((segDist / avgTravelSpeed) * 3600 * 1000)));
        movingTimeMs += estTravelMs;
        const remainingGapMs = Math.max(0, diffMs - estTravelMs);
        // Só classifica como ocioso se AMBOS os pontos confirmam ignição ligada E lacuna <= 10 min
        if (p1.ignition && p2.ignition && remainingGapMs <= MAX_IDLE_GAP_MS) {
          idleTimeMs += remainingGapMs;
        } else {
          stoppedTimeMs += remainingGapMs;
        }
      }

      if (!firstStartTime && t1 > 0) {
        const d = new Date(t1);
        firstStartTime = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      }
      if (t2 > 0) {
        const d = new Date(t2);
        lastStopTime = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      }
    } else {
      // Veículo estacionado / parado: evita inflar OCIOSO em lacunas longas sem sinal (> 10 min)
      if (p1.ignition && p2.ignition && diffMs <= MAX_IDLE_GAP_MS) {
        idleTimeMs += diffMs;
      } else {
        stoppedTimeMs += diffMs;
      }
      if (diffSec >= 15 && diffSec <= 300) {
        microStopsCount++;
      }
    }

    // 1. Viradas Bruscas (hardware OU variação angular física em até 12s)
    let headingDiff = 0;
    if (p2.direction !== undefined && p1.direction !== undefined) {
      headingDiff = Math.abs(p2.direction - p1.direction);
      if (headingDiff > 180) headingDiff = 360 - headingDiff;
    }
    const turnRate = diffSec > 0 ? headingDiff / diffSec : 0;
    const isSharpTurnDetected =
      Boolean(p2.harshCornering) ||
      (s2 >= minTurnSpeed && headingDiff >= minTurnAngle && turnRate >= 12 && diffSec >= 0.5 && diffSec <= 12);
    if (isSharpTurnDetected && t2 - lastSharpTurnTs > TURN_COOLDOWN_MS) {
      sharpTurnsCount++;
      lastSharpTurnTs = t2;
    }

    // 2. Acelerações Bruscas (hardware OU taxa de aceleração física em até 10s)
    const speedGain = s2 - s1;
    const accelRate = diffSec >= 0.5 ? speedGain / diffSec : 0;
    const isHarshAccelDetected =
      Boolean(p2.harshAcceleration) ||
      (speedGain >= minAccelGain && accelRate >= minAccelRate && s1 >= 4 && diffSec >= 0.5 && diffSec <= 10);
    if (isHarshAccelDetected && t2 - lastHarshAccelTs > ACCEL_COOLDOWN_MS) {
      harshAccelCount++;
      lastHarshAccelTs = t2;
    }

    // 3. Frenagens Bruscas (hardware OU taxa de desaceleração física em até 10s)
    const speedDrop = s1 - s2;
    const decelRate = diffSec >= 0.5 ? speedDrop / diffSec : 0;
    const isHarshBrakeDetected =
      Boolean(p2.harshBraking) ||
      (s1 >= 20 && speedDrop >= minDrop && decelRate >= minDecelRate && diffSec >= 0.5 && diffSec <= 10);
    if (isHarshBrakeDetected && t2 - lastHarshBrakeTs > BRAKE_COOLDOWN_MS) {
      harshBrakingCount++;
      lastHarshBrakeTs = t2;
    }
  }

  // Fecha episódio de excesso em aberto ao final do período
  if (activeOverspeed) {
    overspeedEvents.push({
      startTs: activeOverspeed.startTs,
      endTs: activeOverspeed.lastOverTs,
      durationSec: Math.max(0, Math.round((activeOverspeed.lastOverTs - activeOverspeed.startTs) / 1000)),
      maxSpeed: Math.round(activeOverspeed.maxSpeed),
      roadLimit: activeOverspeed.roadLimit,
      roadName: activeOverspeed.roadName,
      lat: activeOverspeed.lat,
      lng: activeOverspeed.lng,
    });
  }

  if (toTsMs && lastPtTs < toTsMs) {
    stoppedTimeMs += toTsMs - lastPtTs;
  }

  const avgBatVolt = batVoltCount > 0 ? Number((batVoltSum / batVoltCount).toFixed(1)) : undefined;
  const finalMinVolt = minBatVolt < 999 ? Number(minBatVolt.toFixed(1)) : undefined;
  const finalMaxVolt = maxBatVolt > 0 ? Number(maxBatVolt.toFixed(1)) : undefined;

  let batteryHealthStatus: 'Excelente' | 'Normal' | 'Atenção' | 'Crítica' = 'Normal';
  if (finalMinVolt !== undefined) {
    if (finalMinVolt >= 12.4 && (finalMaxVolt || 0) >= 13.5) {
      batteryHealthStatus = 'Excelente';
    } else if (finalMinVolt >= 11.9) {
      batteryHealthStatus = 'Normal';
    } else if (finalMinVolt >= 11.4) {
      batteryHealthStatus = 'Atenção';
    } else {
      batteryHealthStatus = 'Crítica';
    }
  }

  const batteryDrainAlert = batteryDrainMinutes >= 5 || (finalMinVolt !== undefined && finalMinVolt < 11.8);
  const calculatedAvg = movingTimeMs > 0 ? dist / (movingTimeMs / 3600000) : 0;
  const avgSpeed = calculatedAvg > 0 ? Math.min(calculatedAvg, maxSpeed || 120) : speedCount > 0 ? speedSum / speedCount : 0;
  const idleHours = idleTimeMs / 3600000;
  const fuelConsumedLiters = Number((dist / 10.5 + idleHours * 0.9).toFixed(1));
  const gpsSignalFidelity = sorted.length > 0 ? Math.round((preciseFidelityCount / sorted.length) * 100) : 0;

  const overspeedCount = overspeedEvents.length;
  const ecoScore = computeEcoScore(
    dist,
    harshBrakingCount,
    sharpTurnsCount,
    harshAccelCount,
    overspeedCount,
    sorted.length
  );

  return {
    distanceKm: Number(dist.toFixed(1)),
    movingTimeMs,
    idleTimeMs,
    stoppedTimeMs,
    maxSpeed: Number(maxSpeed.toFixed(1)),
    avgSpeed: Number(avgSpeed.toFixed(1)),
    sharpTurnsCount,
    harshAccelCount,
    harshBrakingCount,
    overspeedCount,
    overspeedEvents,
    verifiedSpeedPointsCount,
    unverifiedHighSpeedCount,
    microStopsCount,
    firstStartTime,
    lastStopTime,
    minBatteryVoltage: finalMinVolt,
    maxBatteryVoltage: finalMaxVolt,
    avgBatteryVoltage: avgBatVolt,
    batteryDrainMinutes,
    batteryDrainAlert,
    batteryHealthStatus,
    avgSatellites: satCount > 0 ? Math.round(satSum / satCount) : undefined,
    minSatellites: minSat < 999 ? minSat : undefined,
    minAltitude: minAlt < 99999 ? Math.round(minAlt) : undefined,
    maxAltitude: maxAlt > -99999 ? Math.round(maxAlt) : undefined,
    gpsSignalFidelity,
    fuelConsumedLiters,
    ecoScore,
  };
}
