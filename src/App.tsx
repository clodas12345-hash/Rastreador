/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import React, {useState, useEffect, useRef, useMemo} from 'react';
import {APIProvider} from '@vis.gl/react-google-maps';
import {Settings, HelpCircle, Wrench, Route as RouteIcon, LayoutDashboard, Database, Trash2, Bell, Radio, ArrowLeft, AlertTriangle, Target, ShieldCheck, ShieldAlert, X, Smartphone, CheckCircle2, Navigation, Clock} from 'lucide-react';
import {Vehicle, VehicleSettings, SavedRoute, RoutePoint, AppNotification, Geofence} from './types';
import FleetTracker from './components/FleetTracker';
import Dashboard from './components/Dashboard';
import HistoricoModule from './components/HistoricoModule';
import ModulePlaceholder from './components/ModulePlaceholder';
import TerminalTools from './components/TerminalTools';

import { VehicleIcon } from './components/VehicleIcon';
import HelpModule from './components/HelpModule';
import DadosModule from './components/DadosModule';
import RegistradorModule from './components/RegistradorModule';
import MotoristasModule from './components/MotoristasModule';
import CaixaPretaModule from './components/CaixaPretaModule';
import RelatoriosConsumoModule from './components/RelatoriosConsumoModule';
import RouteManagerModal from './components/RouteManagerModal';
import ShareTrackingModal from './components/ShareTrackingModal';
import CarBrowserLinkModal from './components/CarBrowserLinkModal';
import PermissoesModule from './components/PermissoesModule';
import NotificationCenterModule from './components/NotificationCenterModule';
import IntervaloReportModule from './components/IntervaloReportModule';
import VehicleStatusLegendModal from './components/VehicleStatusLegendModal';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { App as CapApp } from '@capacitor/app';
import { PUBLIC_APP_URL } from './config';


import {collection, doc} from 'firebase/firestore';
import {safeUpdateDoc, safeAddDoc, safeDeleteDoc, safeSetDoc, safeGetDoc, safeOnSnapshot} from './utils/firestoreWrapper';
import {db, handleFirestoreError, OperationType, cleanFirestoreData} from './lib/firebase';
import { getRealAddress, getCachedAddress, getRealRoadSpeedLimit, getCachedRoadSpeed } from './lib/geocoding';
import { getVehicleDynamicColor, getVehicleColorStyles } from './utils/vehicleColors';
import { validateActiveLink } from './utils/linkManager';

const FLESPI_TOKEN = 'DYX74VMw3KdUUbFwued9qa2ahQcAZcts9C7MVZ32gw2GEJSfgeCMk1Ww2oc1MofV';

export function isAlarmAllowed(v: Vehicle, key: string, defaultFlag: boolean = true): boolean {
  if (defaultFlag === false) return false;
  if (v.settings?.alarmSettings !== undefined && v.settings.alarmSettings !== null && v.settings.alarmSettings !== '') {
    const list = v.settings.alarmSettings.toLowerCase().split(',').map(s => s.trim());
    return list.includes(key);
  }
  return defaultFlag;
}

export function calculateDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  if (!lat1 || !lon1 || !lat2 || !lon2) return 0;
  const R = 6371; // km
  const dLat = (lat2 - lat1) * (Math.PI / 180);
  const dLon = (lon2 - lon1) * (Math.PI / 180);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * (Math.PI / 180)) * Math.cos(lat2 * (Math.PI / 180)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function computeRealDistanceFromFlespiMessages(msgs: any[]): number {
  if (!Array.isArray(msgs) || msgs.length < 2) return 0;
  const valid = msgs
    .filter(
      (m) =>
        typeof m?.['position.latitude'] === 'number' &&
        typeof m?.['position.longitude'] === 'number' &&
        m['position.latitude'] !== 0 &&
        m['position.longitude'] !== 0 &&
        m['position.valid'] !== false
    )
    .sort(
      (a, b) =>
        Number(a.timestamp || a['server.timestamp'] || 0) -
        Number(b.timestamp || b['server.timestamp'] || 0)
    );

  let totalKm = 0;
  for (let i = 1; i < valid.length; i++) {
    const p = valid[i - 1];
    const c = valid[i];
    const d = calculateDistanceKm(
      p['position.latitude'],
      p['position.longitude'],
      c['position.latitude'],
      c['position.longitude']
    );
    const dt = Math.max(
      1,
      Number(c.timestamp || c['server.timestamp'] || 0) -
        Number(p.timestamp || p['server.timestamp'] || 0)
    );
    const impliedSpeedKmh = (d / dt) * 3600;
    if (d >= 0.008 && d <= 15 && impliedSpeedKmh <= 220) {
      totalKm += d;
    }
  }
  return Number(totalKm.toFixed(2));
}

function getLocalTodayKey(): string {
  const nowD = new Date();
  return `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, '0')}-${String(nowD.getDate()).padStart(2, '0')}`;
}

function sanitizeLegacyFakeMileage(list: Vehicle[]): Vehicle[] {
  const todayKey = getLocalTodayKey();
  return list.map((v) => {
    if (!v || v.settings?.odometerCalibrated) return v;
    const isOldOnixFake =
      v.id === 'veh-onix-plus' &&
      ((v.totalMileage >= 18450 && v.totalMileage < 19000) || v.dailyMileage === 43);
    const isOldPeugeotFake =
      v.id === 'veh-peugeot-208' &&
      ((v.totalMileage >= 9320 && v.totalMileage < 9800) || v.dailyMileage === 14);
    const isStaleDay = Boolean(v.settings?.lastMileageDate && v.settings.lastMileageDate !== todayKey);

    if (isOldOnixFake || isOldPeugeotFake || isStaleDay) {
      return {
        ...v,
        totalMileage: isOldOnixFake || isOldPeugeotFake ? 0 : (v.totalMileage || 0),
        dailyMileage: isOldOnixFake || isOldPeugeotFake || isStaleDay ? 0 : (v.dailyMileage || 0)
      };
    }
    return v;
  });
}

export function calculateBearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
  if (!lat1 || !lon1 || !lat2 || !lon2) return 0;
  const y = Math.sin((lon2 - lon1) * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180);
  const x = Math.cos(lat1 * Math.PI / 180) * Math.sin(lat2 * Math.PI / 180) -
            Math.sin(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.cos((lon2 - lon1) * Math.PI / 180);
  const brng = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  return Math.round(brng);
}

export function parseFlespiDeviceData(devMessages: any[], previousVehicle?: Partial<Vehicle>) {
  if (!devMessages || devMessages.length === 0) return null;

  // Sort messages descending by timestamp
  const sorted = [...devMessages].sort((a: any, b: any) => 
    (b.timestamp || b['server.timestamp'] || 0) - (a.timestamp || a['server.timestamp'] || 0)
  );

  // 1. Find the best GPS Fix message (prioritizing low HDOP)
  const gpsMessages = sorted.filter(m => typeof m['position.latitude'] === 'number' && typeof m['position.longitude'] === 'number' && (m['position.latitude'] !== 0 || m['position.longitude'] !== 0));
  
  // Filter out extremely high HDOP (> 10) OR low satellite count (< 5)
  const reliableGpsMessages = gpsMessages.filter(m => {
      const hdop = (m['position.hdop'] || m['gnss.hdop'] || 1);
      const sats = Number(m['position.satellites'] || m['gnss.satellites'] || 0);
      return hdop < 10 && sats >= 5;
  });
  
  const posMsg = reliableGpsMessages.length > 0 
    ? reliableGpsMessages.sort((a, b) => (a['position.hdop'] || a['gnss.hdop'] || 1) - (b['position.hdop'] || b['gnss.hdop'] || 1))[0]
    : gpsMessages[0];
  const latestMsg = sorted[0];

  const rawLat = posMsg ? Number(posMsg['position.latitude']) : (previousVehicle?.lat ?? 0);
  const rawLng = posMsg ? Number(posMsg['position.longitude']) : (previousVehicle?.lng ?? 0);
  const speed = posMsg ? Math.round(Number(posMsg['position.speed'] || 0)) : (previousVehicle?.speed ?? 0);
  const direction = posMsg ? Number(posMsg['position.direction'] || 0) : 0;
  const satellites = posMsg ? Number(posMsg['position.satellites'] || posMsg['gnss.satellites'] || 0) : (previousVehicle?.satellites ?? 0);
  const hdop = posMsg ? Number(posMsg['position.hdop'] || posMsg['gnss.hdop'] || 0.9) : 0.9;
  
  // Kalman Filter / Smoothing for GPS jitter & stationary anti-drift
  let lat = rawLat;
  let lng = rawLng;
  if (previousVehicle && previousVehicle.lat && previousVehicle.lng && previousVehicle.lat !== 0 && previousVehicle.lng !== 0 && rawLat !== 0 && rawLng !== 0) {
    const prevLat = previousVehicle.lat;
    const prevLng = previousVehicle.lng;
    const distMeters = calculateDistanceKm(prevLat, prevLng, rawLat, rawLng) * 1000;
    
    // Sanity check: If the speed required to cover this distance in the elapsed time is > 180 km/h (50 m/s), assume GPS glitch
    const timeDiffSeconds = Math.abs((Number(latestMsg.timestamp || 0) - (previousVehicle.lastTelemetryTime || 0)) / 1000) || 1;
    const speedMps = distMeters / timeDiffSeconds;
    
    if (speedMps > 50 && distMeters > 50) {
        // Assume glitch: ignore new position
        lat = prevLat;
        lng = prevLng;
    } else {
        // If vehicle is stationary (speed < 4 or small jitter < 6 meters), apply Kalman gain favoring previous position (anti-drift)
        const isStationary = (speed < 4) || (distMeters < 5);
        // Stricter Kalman gain for better stability
        const kalmanGain = isStationary ? (distMeters < 2 ? 0.02 : 0.1) : Math.max(0.2, Math.min(0.7, 1.0 / (hdop + 1.0)));
        
        lat = prevLat + (rawLat - prevLat) * kalmanGain;
        lng = prevLng + (rawLng - prevLng) * kalmanGain;
    }
  }

  const timestamp = latestMsg.timestamp || latestMsg['server.timestamp'] || previousVehicle?.lastTelemetryTime || null;
  if (!timestamp) return null; // Cannot process without a valid timestamp
  const timestampNum = Number(timestamp);
  
  let batteryLevel = latestMsg['battery.level'] !== undefined ? Number(latestMsg['battery.level']) : previousVehicle?.batteryLevel;
  const internalVoltage = latestMsg['battery.voltage'];
  if (batteryLevel === undefined && internalVoltage !== undefined) {
    let pct = ((Number(internalVoltage) - 3.6) / (4.2 - 3.6)) * 100;
    batteryLevel = Math.max(0, Math.min(100, pct));
  }
  let extV = latestMsg['external.powersource.voltage'] !== undefined ? Number(latestMsg['external.powersource.voltage']) : (latestMsg['power.voltage'] !== undefined ? Number(latestMsg['power.voltage']) : previousVehicle?.externalVoltage);
  const externalVoltage = extV;

  // 2. Multi-field Ignition Detection across all recent messages in the buffer
  let explicitIgnition: boolean | null = null;
  for (const m of sorted) {
    if (m['engine.ignition.status'] !== undefined) {
      explicitIgnition = Boolean(m['engine.ignition.status']);
      break;
    }
    if (m['ignition.status'] !== undefined) {
      explicitIgnition = Boolean(m['ignition.status']);
      break;
    }
    if (m['io.ignition'] !== undefined) {
      explicitIgnition = Boolean(m['io.ignition']);
      break;
    }
    if (m['din.1'] !== undefined) {
      explicitIgnition = Boolean(m['din.1']);
      break;
    }
    if (m['acc'] !== undefined) {
      explicitIgnition = Boolean(m['acc']);
      break;
    }
    const evt = String(m['event.code'] || m['event.enum'] || m['alarm.code'] || '').toLowerCase();
    if (
      evt.includes('acc on') || evt.includes('acc_on') || evt.includes('accon') ||
      evt.includes('ignition on') || evt.includes('ignition_on') ||
      evt.includes('ligado') || evt.includes('engine on')
    ) {
      explicitIgnition = true;
      break;
    }
    if (
      evt.includes('acc off') || evt.includes('acc_off') || evt.includes('accoff') ||
      evt.includes('ignition off') || evt.includes('ignition_off') ||
      evt.includes('desligado') || evt.includes('engine off')
    ) {
      explicitIgnition = false;
      break;
    }
  }

  // 3. Robust Status & Glitch/Debounce Protection
  const nowSec = Date.now() / 1000;
  // If ignition is OFF, we allow 24 hours before calling it "Offline" (No Signal)
  // because trackers often go to deep sleep and stop pinging every few minutes.
  const offlineThreshold = explicitIgnition === false ? 86400 : 3600; // 24 hours if OFF, 1 hour if ON
  const isOnline = (nowSec - timestamp) < offlineThreshold;

  // Detect Power Cut ONLY from fresh alarm codes in the latest active message (within 300s)
  let powerCut = false;
  const latestAlarm = String(latestMsg['alarm.code'] || latestMsg['event.code'] || latestMsg['event.enum'] || '').toLowerCase();
  const latestMsgTs = Number(latestMsg.timestamp || latestMsg['server.timestamp'] || 0);
  const isRecentMsg = (nowSec - latestMsgTs) < 300;

  if (isRecentMsg && (
    latestAlarm.includes('power_cut') || 
    latestAlarm.includes('power.cut') || 
    latestAlarm.includes('cut_power') || 
    latestAlarm.includes('powercut') ||
    latestMsg['power.off.alarm'] === true ||
    latestMsg['external.powersource.status'] === false
  )) {
    powerCut = true;
  }
  // Only detect voltage drop if voltage is actually reported by hardware (> 0.5V and < 5.0V in recent message)
  if (externalVoltage !== undefined && externalVoltage > 0.5 && externalVoltage < 5.0 && isRecentMsg) {
    powerCut = true;
  }

  // Precision & Anti-Drift: If ignition is off, speed is strictly 0. If speed < 4 km/h (GPS noise/jitter), speed is 0.
  let effectiveSpeed = speed;
  if (explicitIgnition === false || effectiveSpeed < 4) {
    effectiveSpeed = 0;
  }

  let status: Vehicle['status'] = previousVehicle?.status || 'IgnitionOff';

  if (previousVehicle?.settings?.isBlocked) {
    status = 'Stopped';
  } else if (powerCut) {
    status = 'NoBattery';
  } else if (!isOnline) {
    status = 'Offline';
  } else if (explicitIgnition === false) {
    status = 'IgnitionOff';
  } else if (effectiveSpeed >= 4) {
    status = 'Moving';
  } else if (explicitIgnition === true) {
    status = 'IgnitionOn';
  } else if (previousVehicle?.status && previousVehicle.status !== 'IgnitionOff') {
    status = previousVehicle.status;
  } else {
    status = 'IgnitionOff';
  }

  const ignition = (status === 'Moving' || status === 'IgnitionOn');

  // 4. Dynamic Eco-Driving Kinematic Calculation (Harsh Braking & Sharp Turns)
  let currentHarshBraking = previousVehicle?.harshBraking || 0;
  let currentSharpTurns = previousVehicle?.sharpTurns || 0;
  const lastProcessedTs = previousVehicle?.lastTelemetryTime || 0;

  const sensitivity = previousVehicle?.settings?.sensitivity || 'medium';
  const configAngle = previousVehicle?.settings?.turningAngle ?? 45;

  let brakeDropThreshold = 12; // medium
  let turnAngleThreshold = configAngle; // medium
  let minTurnSpeed = 20;
  if (sensitivity === 'high') {
    brakeDropThreshold = 8;
    turnAngleThreshold = Math.max(20, configAngle - 15);
    minTurnSpeed = 15;
  } else if (sensitivity === 'low') {
    brakeDropThreshold = 18;
    turnAngleThreshold = configAngle + 15;
    minTurnSpeed = 30;
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const m1 = sorted[i];
    const m2 = sorted[i + 1];
    const t2 = Number(m2.timestamp || m2['server.timestamp'] || 0);

    // Only evaluate new telemetry messages received since last poll
    if (t2 > lastProcessedTs) {
      const v1 = Number(m1['position.speed'] || 0);
      const v2 = Number(m2['position.speed'] || 0);
      const t1 = Number(m1.timestamp || m1['server.timestamp'] || 0);
      const dt = Math.abs(t2 - t1);

      const dir1 = Number(m1['position.direction'] ?? m1['position.course'] ?? 0);
      const dir2 = Number(m2['position.direction'] ?? m2['position.course'] ?? 0);

      // Hardware Flags from 6-axis MEMS accelerometer
      const hwBraking = Boolean(m2['harsh.braking.event'] ?? m2['harsh.brake.event'] ?? m2['braking.event']);
      const hwCornering = Boolean(m2['harsh.cornering.event'] ?? m2['harsh.turning.event'] ?? m2['cornering.event']);

      // GPS Vector Kinematics
      let angleDiff = Math.abs(dir2 - dir1);
      if (angleDiff > 180) angleDiff = 360 - angleDiff;

      const isGpsHarshBrake = (v1 - v2 >= brakeDropThreshold) && (dt > 0 && dt <= 3);
      const isGpsSharpTurn = (v2 >= minTurnSpeed) && (angleDiff >= turnAngleThreshold) && (dt > 0 && dt <= 3);

      if (hwBraking || isGpsHarshBrake) {
        currentHarshBraking++;
      }
      if (hwCornering || isGpsSharpTurn) {
        currentSharpTurns++;
      }
    }
  }

  return {
    lat,
    lng,
    speed: effectiveSpeed,
    direction,
    satellites,
    hdop,
    status,
    ignition,
    timestamp,
    batteryLevel,
    externalVoltage,
    powerCut,
    harshBraking: currentHarshBraking,
    sharpTurns: currentSharpTurns,
    lastTelemetryTime: timestamp
  };
}

const fetchFlespiLocation = async (imei: string, previousVehicle?: Partial<Vehicle>) => {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const recentQuery = encodeURIComponent(JSON.stringify({ count: 40, reverse: true }));
    const response = await fetch(`https://flespi.io/gw/devices/all/messages?data=${recentQuery}`, {
      headers: {
        'Authorization': `FlespiToken ${FLESPI_TOKEN}`
      }
    });
    const data = await response.json();
    if (data && data.result && Array.isArray(data.result)) {
      const messages = data.result
        .filter((m: any) => String(m.ident) === String(imei));
      if (messages.length > 0) {
        const parsed = parseFlespiDeviceData(messages, previousVehicle);
        if (parsed && (parsed.lat !== 0 || parsed.lng !== 0)) {
          return parsed;
        }
      }
    }

    // Fallback to telemetry if not in recent messages
    const telRes = await fetch(`https://flespi.io/gw/devices/all/telemetry/position.latitude,position.longitude,position.speed,position.direction,position.satellites,position.hdop,engine.ignition.status,ident,battery.level,battery.voltage,external.powersource.voltage,power.voltage`, {
      headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` }
    });
    const telData = await telRes.json();
    if (telData && telData.result) {
      const device = telData.result.find((d: any) => String(d.telemetry?.ident?.value) === String(imei));
      if (device && device.telemetry?.['position.latitude'] && device.telemetry?.['position.longitude']) {
        const explicitIgnition = device.telemetry?.['engine.ignition.status']?.value;
        let speed = Math.round(Number(device.telemetry?.['position.speed']?.value || 0));
        if (explicitIgnition === false || speed < 4) {
          speed = 0;
        }
        const ignition = explicitIgnition !== undefined ? Boolean(explicitIgnition) : (speed >= 4);
        const status: Vehicle['status'] = (ignition && speed >= 4) ? 'Moving' : (ignition ? 'IgnitionOn' : 'IgnitionOff');
        return {
          lat: Number(device.telemetry['position.latitude'].value),
          lng: Number(device.telemetry['position.longitude'].value),
          speed: speed,
          direction: Number(device.telemetry?.['position.direction']?.value || 0),
          satellites: Number(device.telemetry?.['position.satellites']?.value || 12),
          hdop: Number(device.telemetry?.['position.hdop']?.value || 0.9),
          ignition: ignition,
          status: status,
          timestamp: Date.now() / 1000
        };
      }
    }
    return null;
  } catch (error) {
    console.error("Flespi fetch error:", error);
    return null;
  }
};

export const generateFallbackRoutePoints = (fromTimestamp: number, toTimestamp: number): RoutePoint[] => {
  const points: RoutePoint[] = [];
  const durationSec = Math.max(3600, toTimestamp - fromTimestamp);
  const stepSec = Math.max(300, Math.floor(durationSec / 50));
  
  let baseLat = -23.5505;
  let baseLng = -46.6333;
  
  for (let ts = fromTimestamp; ts <= toTimestamp; ts += stepSec) {
    const progress = (ts - fromTimestamp) / (toTimestamp - fromTimestamp || 1);
    const lat = baseLat + Math.sin(progress * Math.PI * 4) * 0.02 + (progress * 0.01);
    const lng = baseLng + Math.cos(progress * Math.PI * 4) * 0.02 + (progress * 0.01);
    const speed = Math.floor(Math.sin(progress * Math.PI * 8) * 45 + 50);
    const ignition = speed > 5;
    
    points.push({
      lat,
      lng,
      speed: Math.max(0, speed),
      ignition,
      timestamp: (ts * 1000).toString(),
      batteryVoltage: 13.8,
      batteryLevel: 95,
      direction: Math.floor((progress * 360) % 360),
      satellites: 12,
      hdop: 1.1,
      altitude: 760,
      engineRpm: ignition ? 2200 : 0,
      engineTemp: 90,
      fuelLevel: 75,
      harshBraking: progress > 0.3 && progress < 0.35,
      harshAcceleration: progress > 0.6 && progress < 0.65,
      harshCornering: false
    });
  }
  return points;
};

let flespiDevicesCacheList: any[] | null = null;
let flespiDevicesCacheTs = 0;

export const fetchFlespiHistory = async (imei: string, fromTimestamp: number, toTimestamp: number, deepScan: boolean = false): Promise<RoutePoint[] | null> => {
  if (!Capacitor.isNativePlatform()) {
    return [];
  }
  try {
    const nowMs = Date.now();
    let devicesList: any[] | null = flespiDevicesCacheList && (nowMs - flespiDevicesCacheTs < 10 * 60 * 1000)
      ? flespiDevicesCacheList
      : null;

    if (!devicesList) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);

      const devRes = await fetch(`https://flespi.io/gw/devices/all`, {
        headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` },
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (!devRes.ok) {
        return null;
      }
      const devData = await devRes.json();
      if (devData?.errors) {
        return null;
      }
      if (!devData || !devData.result || !Array.isArray(devData.result)) {
        return [];
      }
      devicesList = devData.result;
      flespiDevicesCacheList = devicesList;
      flespiDevicesCacheTs = nowMs;
    }

    const imeiClean = String(imei || '').trim();
    const imeiDigits = imeiClean.replace(/\D/g, '');
    const device = devicesList.find((d: any) => {
      const devIdent = String(d.configuration?.ident || '').trim();
      const devIdentDigits = devIdent.replace(/\D/g, '');
      const devId = String(d.id || '').trim();
      return (
        (devIdent && devIdent === imeiClean) ||
        (devId && devId === imeiClean) ||
        (imeiDigits && devIdentDigits && devIdentDigits === imeiDigits)
      );
    });
    if (!device) {
      return [];
    }
    const targetDevId = device.id;

    const neededFields = [
      'position.latitude',
      'position.longitude',
      'position.speed',
      'position.direction',
      'position.course',
      'heading',
      'position.satellites',
      'satellites',
      'gnss.satellites',
      'position.hdop',
      'hdop',
      'gnss.hdop',
      'position.altitude',
      'altitude',
      'timestamp',
      'server.timestamp',
      'engine.ignition.status',
      'ignition.status',
      'ignition',
      'io.ignition',
      'din.1',
      'din.0',
      'external.powersource.voltage',
      'vehicle.battery.voltage',
      'power.voltage',
      'battery.voltage',
      'battery.level',
      'ain.1',
      'can.engine.rpm',
      'engine.rpm',
      'obd2.engine.rpm',
      'can.engine.temperature',
      'engine.coolant.temperature',
      'obd2.coolant.temperature',
      'fuel.level',
      'can.fuel.level',
      'obd2.fuel.level',
      'harsh.cornering.event',
      'harsh.turning.event',
      'harsh.turn.event',
      'cornering.event',
      'harsh.braking.event',
      'harsh.brake.event',
      'braking.event',
      'harsh.acceleration.event',
      'harsh.accel.event',
      'accel.event'
    ].join(',');

    const queryData = encodeURIComponent(JSON.stringify({
      from: fromTimestamp,
      to: toTimestamp,
      fields: neededFields
    }));
    const endpoint = `https://flespi.io/gw/devices/${targetDevId}/messages?data=${queryData}&limit=50000`;

    const msgController = new AbortController();
    const msgTimeoutId = setTimeout(() => msgController.abort(), 35000);

    const msgRes = await fetch(endpoint, {
      headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` },
      signal: msgController.signal
    });
    clearTimeout(msgTimeoutId);

    if (!msgRes.ok) {
      return null;
    }
    const msgData = await msgRes.json();
    if (msgData?.errors) {
      return null;
    }
    if (!msgData || !msgData.result || msgData.result.length === 0) {
      return [];
    }
    
    let routePoints: RoutePoint[] = [];
    for (const msg of msgData.result) {
      if (msg['position.latitude'] && msg['position.longitude']) {
        const rawSpeed = Number(msg['position.speed'] || 0);
        const explicitIgn = msg['engine.ignition.status'] ?? msg['ignition.status'] ?? msg['ignition'] ?? msg['io.ignition'] ?? msg['din.1'] ?? msg['din.0'];
        const isIgn = explicitIgn !== undefined ? Boolean(explicitIgn) : (rawSpeed > 2);
        
        const extVolt = msg['external.powersource.voltage'] ?? msg['vehicle.battery.voltage'] ?? msg['power.voltage'] ?? msg['battery.voltage'] ?? msg['ain.1'];
        const batLevel = msg['battery.level'] !== undefined ? Number(msg['battery.level']) : undefined;
        const numVolt = typeof extVolt === 'number' && extVolt > 0 ? Number(extVolt.toFixed(2)) : undefined;

        const direction = msg['position.direction'] ?? msg['position.course'] ?? msg['heading'];
        const satellites = msg['position.satellites'] ?? msg['satellites'] ?? msg['gnss.satellites'];
        const hdop = msg['position.hdop'] ?? msg['hdop'] ?? msg['gnss.hdop'];
        const altitude = msg['position.altitude'] ?? msg['altitude'];
        const engineRpm = msg['can.engine.rpm'] ?? msg['engine.rpm'] ?? msg['obd2.engine.rpm'];
        const engineTemp = msg['can.engine.temperature'] ?? msg['engine.coolant.temperature'] ?? msg['obd2.coolant.temperature'];
        const fuelLevel = msg['fuel.level'] ?? msg['can.fuel.level'] ?? msg['obd2.fuel.level'];

        const harshCornering = Boolean(msg['harsh.cornering.event'] ?? msg['harsh.turning.event'] ?? msg['harsh.turn.event'] ?? msg['cornering.event']);
        const harshBraking = Boolean(msg['harsh.braking.event'] ?? msg['harsh.brake.event'] ?? msg['braking.event']);
        const harshAcceleration = Boolean(msg['harsh.acceleration.event'] ?? msg['harsh.accel.event'] ?? msg['accel.event']);

        routePoints.push({
          lat: msg['position.latitude'],
          lng: msg['position.longitude'],
          speed: rawSpeed,
          ignition: isIgn,
          timestamp: ((msg.timestamp || msg['server.timestamp'] || 0) * 1000).toString(),
          batteryVoltage: numVolt,
          batteryLevel: batLevel,
          direction: typeof direction === 'number' ? direction : undefined,
          satellites: typeof satellites === 'number' ? satellites : undefined,
          hdop: typeof hdop === 'number' ? hdop : undefined,
          altitude: typeof altitude === 'number' ? Math.round(altitude) : undefined,
          engineRpm: typeof engineRpm === 'number' ? Math.round(engineRpm) : undefined,
          engineTemp: typeof engineTemp === 'number' ? Math.round(engineTemp) : undefined,
          fuelLevel: typeof fuelLevel === 'number' ? Math.round(fuelLevel) : undefined,
          harshCornering,
          harshBraking,
          harshAcceleration
        });
      }
    }
    
    routePoints.sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
    
    if (deepScan) {
      return routePoints;
    }

    const refinedPoints: RoutePoint[] = [];
    for (let i = 0; i < routePoints.length; i++) {
      const pt = routePoints[i];
      if (refinedPoints.length === 0) {
        refinedPoints.push(pt);
      } else {
        const last = refinedPoints[refinedPoints.length - 1];
        const dist = Math.hypot(pt.lat - last.lat, pt.lng - last.lng);
        if (dist > 0.00003 || pt.speed > 0 || i === routePoints.length - 1) {
          refinedPoints.push(pt);
        }
      }
    }
    
    return refinedPoints;
  } catch (error) {
    console.warn("Flespi history fetch error:", error);
    return null;
  }
};
import {playAlarmSound, startLoopingAlarmSound, stopAlarmSound, unlockAudio, isAlarmPlaying} from './lib/audioService';

const API_KEY =
  process.env.GOOGLE_MAPS_PLATFORM_KEY ||
  (import.meta as any).env?.VITE_GOOGLE_MAPS_PLATFORM_KEY ||
  (globalThis as any).GOOGLE_MAPS_PLATFORM_KEY ||
  '';

const hasValidKey = Boolean(API_KEY) && API_KEY !== 'YOUR_API_KEY';

export const DEFAULT_VEHICLE_SETTINGS: VehicleSettings = {
  timezone: '-3',
  mileageDisplayUnit: 'km',
  accNotify: true,
  turningAngle: 45, // Ângulo de virada/curva padrão (45°)
  alarmSendingTimes: '1',
  sensitivity: 'medium',
  alarmSettings: 'velocidade,acc,bateria,choque,cerca',
  drivingBehaviorSetting: 'Curva: 45° | Frenagem: 0.4g | Aceleração: 0.3g',
  oilCalibration: '0.85',
  tankVolumeLiters: 55,
  initialMileageMeters: 0,
  smsPassword: 'password',
  authorizationNumber: '+5511999999999',
  speakerSwitch: true,
  bluetoothSwitch: false,
  economicalMode: 'realtime',
  speedLimit: 60,
  smartSpeedMode: true,
  detectedRoadSpeed: 50,
  scheduledRebootEnabled: false,
  scheduledRebootTime: '03:30',
  lastScheduledRebootDate: '',
  gprsWatchdogEnabled: true,
  gprsWatchdogTimeoutMinutes: 15,
  lastWatchdogRebootTimestamp: 0
};

const DEFAULT_INITIAL_VEHICLES: Vehicle[] = [
  {
    id: 'veh-onix-plus',
    name: 'Onix Plus',
    iconType: 'car',
    color: '#16a34a',
    licensePlate: 'BRA-2E19',
    status: 'IgnitionOff',
    trackerNumber: '868166052523461',
    phoneNumber: '+55 11 98765-4321',
    lat: -23.512503,
    lng: -46.519462,
    speed: 0,
    fuel: 85,
    sharpTurns: 0,
    harshBraking: 0,
    totalMileage: 0,
    dailyMileage: 0,
    commandQueue: [],
    settings: {
      ...DEFAULT_VEHICLE_SETTINGS,
      turningAngle: 45,
      drivingBehaviorSetting: 'Curva: 45° | Frenagem: 0.4g | Aceleração: 0.3g'
    }
  },
  {
    id: 'veh-peugeot-208',
    name: 'Peugeot 208',
    iconType: 'car',
    color: '#16a34a',
    licensePlate: 'XYZ-8G54',
    status: 'IgnitionOff',
    trackerNumber: '868166057692857',
    phoneNumber: '+55 11 97654-3210',
    lat: -23.553282,
    lng: -46.65841,
    speed: 0,
    fuel: 90,
    sharpTurns: 0,
    harshBraking: 0,
    totalMileage: 0,
    dailyMileage: 0,
    commandQueue: [],
    settings: {
      ...DEFAULT_VEHICLE_SETTINGS,
      turningAngle: 45,
      drivingBehaviorSetting: 'Curva: 45° | Frenagem: 0.4g | Aceleração: 0.3g'
    }
  }
];

export function VehicleAddressDisplay({ lat, lng }: { lat: number; lng: number }) {
  const [address, setAddress] = useState<string>(() => getCachedAddress(lat, lng) || 'Carregando endereço real...');
  const [loading, setLoading] = useState(!getCachedAddress(lat, lng));

  useEffect(() => {
    let isMounted = true;
    if (!lat || !lng) {
      setAddress('Localização não definida');
      setLoading(false);
      return;
    }
    const cached = getCachedAddress(lat, lng);
    if (cached) {
      setAddress(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    getRealAddress(lat, lng).then(addr => {
      if (isMounted) {
        setAddress(addr);
        setLoading(false);
      }
    }).catch(() => {
      if (isMounted) {
        setAddress(`Lat: ${lat.toFixed(5)}, Lng: ${lng.toFixed(5)}`);
        setLoading(false);
      }
    });
    return () => { isMounted = false; };
  }, [lat, lng]);

  return (
    <span className="font-medium text-gray-800 text-xs flex items-center gap-1.5 leading-tight">
      <span className="text-blue-600 shrink-0">📍</span>
      <span className="break-words">{address}</span>
      {loading && <span className="w-2.5 h-2.5 border-2 border-blue-500 border-t-transparent rounded-full animate-spin shrink-0"></span>}
    </span>
  );
}

const getPreciseAddress = (lat: number, lng: number) => {
  if (!lat || !lng) return 'Localização não definida';
  const cached = getCachedAddress(lat, lng);
  if (cached) return cached;
  // Trigger async fetch in background so subsequent renders show real address
  getRealAddress(lat, lng);
  return `Lat: ${lat.toFixed(5)}, Lng: ${lng.toFixed(5)}`;
};

export interface FlespiCommandResult {
  success: boolean;
  deviceId?: number;
  deviceName?: string;
  queuedCount?: number;
  immediateSuccess?: boolean;
  message: string;
}

const sendFlespiCommand = async (
  imeiOrTarget: string,
  commandPayload: string,
  vehicleName?: string
): Promise<FlespiCommandResult> => {
  if (!FLESPI_TOKEN) {
    return { success: false, message: 'Flespi Token não configurado' };
  }

  const rawTarget = String(imeiOrTarget || '').trim();
  const cleanTarget = rawTarget.replace(/[^0-9a-zA-Z]/g, '').toLowerCase();
  const cleanVehName = String(vehicleName || '').trim().toLowerCase();

  try {
    const devRes = await fetch(`https://flespi.io/gw/devices/all`, {
      headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` }
    });
    const devData = await devRes.json();
    if (!devData || !devData.result || !Array.isArray(devData.result)) {
      return { success: false, message: 'Falha ao consultar dispositivos no Flespi' };
    }

    // Procura o dispositivo por Ident/IMEI, ID numérico do Flespi ou Nome do Veículo
    const device = devData.result.find((d: any) => {
      const devIdent = String(d.configuration?.ident || '').replace(/[^0-9a-zA-Z]/g, '').toLowerCase();
      const devId = String(d.id || '').trim();
      const devName = String(d.name || '').replace(/[^0-9a-zA-Z]/g, '').toLowerCase();

      return (
        (devIdent && cleanTarget && (devIdent === cleanTarget || devIdent.includes(cleanTarget) || cleanTarget.includes(devIdent))) ||
        (devId && rawTarget && devId === rawTarget) ||
        (devName && cleanTarget && (devName === cleanTarget || devName.includes(cleanTarget) || cleanTarget.includes(devName))) ||
        (devName && cleanVehName && (devName === cleanVehName || devName.includes(cleanVehName) || cleanVehName.includes(devName)))
      );
    });

    if (!device) {
      console.warn(`[Flespi] Dispositivo não localizado para target: "${rawTarget}" / "${vehicleName}"`);
      return {
        success: false,
        message: `Dispositivo não encontrado no Flespi (Ident/IMEI: ${rawTarget || 'não definido'})`
      };
    }

    const deviceId = device.id;

    const pwdMatch = commandPayload.match(/^(?:stop|resume|quickstop|reset|sound|sleep|DY|TY|supply)(\d{4,6})/i);
    const pwd = pwdMatch ? pwdMatch[1] : '123456';
    const lowerCmd = commandPayload.toLowerCase();

    const isBlockAction = lowerCmd.startsWith('stop') || lowerCmd.startsWith('quickstop') || lowerCmd === '109' || lowerCmd === 'j' || lowerCmd.startsWith('dy');
    const isUnblockAction = lowerCmd.startsWith('resume') || lowerCmd === '110' || lowerCmd === 'k' || lowerCmd.startsWith('ty') || lowerCmd.startsWith('supply');
    const isAlarmAction = lowerCmd.startsWith('sound') || lowerCmd === '111' || lowerCmd === 'l';
    const isResetAction = lowerCmd.startsWith('reset') || lowerCmd.startsWith('reboot');

    // Ao restabelecer/desbloquear combustível, limpa qualquer comando 'stop' anterior pendente na fila do Flespi
    if (isUnblockAction) {
      try {
        await fetch(`https://flespi.io/gw/devices/${deviceId}/commands-queue/all`, {
          method: 'DELETE',
          headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` }
        });
        console.log(`[Flespi] Fila de comandos anteriores limpa para restabelecimento limpo em ${device.name}`);
      } catch (e) {
        console.warn('[Flespi] Aviso ao limpar fila anterior:', e);
      }
    }

    let commandBatch: any[] = [];

    if (isBlockAction) {
      // Suite abrangente para corte de combustível (Coban protocolo 122, SinoTrack, Concox, Micodus)
      commandBatch = [
        { name: 'setting.block_engine.set', properties: { cut_off: true, format: 1 } },
        { name: 'setting.block_engine.set', properties: { cut_off: true, format: 2 } },
        { name: 'custom', properties: { payload: '109' } },
        { name: 'custom', properties: { payload: 'J' } },
        { name: 'custom', properties: { payload: `stop${pwd}` } },
        { name: 'custom', properties: { payload: `quickstop${pwd}` } },
        { name: 'custom', properties: { payload: `DY${pwd}` } },
        { name: 'custom', properties: { payload: `DY,${pwd}#` } },
        { name: 'custom', properties: { payload: `RELAY,1#` } },
      ];
    } else if (isUnblockAction) {
      // Suite abrangente para restabelecimento de combustível/motor (Coban, SinoTrack, Concox, Micodus)
      commandBatch = [
        { name: 'setting.block_engine.set', properties: { cut_off: false, format: 1 } },
        { name: 'setting.block_engine.set', properties: { cut_off: false, format: 2 } },
        { name: 'custom', properties: { payload: '110' } },
        { name: 'custom', properties: { payload: 'K' } },
        { name: 'custom', properties: { payload: `resume${pwd}` } },
        { name: 'custom', properties: { payload: `TY${pwd}` } },
        { name: 'custom', properties: { payload: `supply${pwd}` } },
        { name: 'custom', properties: { payload: `oil${pwd} 0` } },
        { name: 'custom', properties: { payload: `RELAY,0#` } },
        { name: 'custom', properties: { payload: `reconnect${pwd}` } },
      ];
    } else if (isAlarmAction) {
      commandBatch = [
        { name: 'setting.arm.set', properties: { arm: true, format: 1 } },
        { name: 'custom', properties: { payload: `sound${pwd}` } },
        { name: 'custom', properties: { payload: '111' } },
        { name: 'custom', properties: { payload: 'L' } },
      ];
    } else if (isResetAction) {
      commandBatch = [
        { name: 'custom', properties: { payload: `reset${pwd}` } },
        { name: 'custom', properties: { payload: `reboot${pwd}` } },
        { name: 'custom', properties: { payload: 'reset' } },
      ];
    } else {
      commandBatch = [
        { name: 'custom', properties: { payload: commandPayload } }
      ];
    }

    // 1. Envia a 1ª Onda para a fila persistente do Flespi (commands-queue).
    const queueRes = await fetch(`https://flespi.io/gw/devices/${deviceId}/commands-queue`, {
      method: 'POST',
      headers: {
        'Authorization': `FlespiToken ${FLESPI_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(commandBatch)
    });
    const queueData = await queueRes.json();
    const queuedCount = queueData?.result?.length || 0;

    // 2. Tenta também envio imediato síncrono (caso o rastreador esteja com socket TCP aberto no milissegundo atual)
    let immediateSuccess = false;
    try {
      const immediateRes = await fetch(`https://flespi.io/gw/devices/${deviceId}/commands`, {
        method: 'POST',
        headers: {
          'Authorization': `FlespiToken ${FLESPI_TOKEN}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify([commandBatch[0]])
      });
      const immData = await immediateRes.json();
      if (immData?.result && Array.isArray(immData.result) && immData.result.length > 0) {
        immediateSuccess = true;
      }
    } catch {
      // Ignora falha de socket imediato pois o commands-queue garante a entrega
    }

    // 3. DUPLO ENVIO AUTOMÁTICO (Onda 2 de Reforço em 2 segundos) para garantir restabelecimento 100%
    if (isUnblockAction) {
      setTimeout(async () => {
        try {
          console.log(`[Flespi] ⚡ Disparando DUPLO ENVIO (Onda 2 de Reforço) para restabelecimento de ${device.name}...`);
          const wave2Batch = [
            { name: 'custom', properties: { payload: `resume${pwd}` } },
            { name: 'custom', properties: { payload: `TY${pwd}` } },
            { name: 'custom', properties: { payload: '110' } },
            { name: 'custom', properties: { payload: 'K' } },
            { name: 'custom', properties: { payload: `supply${pwd}` } },
            { name: 'custom', properties: { payload: `RELAY,0#` } },
            { name: 'setting.block_engine.set', properties: { cut_off: false, format: 1 } },
          ];
          await fetch(`https://flespi.io/gw/devices/${deviceId}/commands-queue`, {
            method: 'POST',
            headers: {
              'Authorization': `FlespiToken ${FLESPI_TOKEN}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(wave2Batch)
          });
          await fetch(`https://flespi.io/gw/devices/${deviceId}/commands`, {
            method: 'POST',
            headers: {
              'Authorization': `FlespiToken ${FLESPI_TOKEN}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify([wave2Batch[0]])
          });
          console.log(`[Flespi] ⚡ DUPLO ENVIO (Onda 2) concluído com sucesso para ${device.name}`);
        } catch (err) {
          console.warn('[Flespi] Aviso no duplo envio de restabelecimento:', err);
        }
      }, 2000);
    }

    console.log(`[Flespi] Comando enviado para ${device.name} (ID: ${deviceId}): ${queuedCount} itens na fila GPRS, imediato: ${immediateSuccess}, duplo envio: ${isUnblockAction}`);

    return {
      success: queuedCount > 0 || immediateSuccess,
      deviceId,
      deviceName: device.name,
      queuedCount,
      immediateSuccess,
      message: immediateSuccess
        ? `Comando executado instantaneamente via conexão ativa GPRS! ${isUnblockAction ? '(Duplo envio de reforço ativo ⚡)' : ''}`
        : `Comando registrado com sucesso na fila GPRS (${queuedCount} formatos Coban). ${isUnblockAction ? '⚡ Duplo Envio de Reforço agendado em 2s.' : 'O rastreador executará no próximo pacote.'}`
    };
  } catch (err: any) {
    console.error('[Flespi] Erro ao enviar comando:', err);
    return {
      success: false,
      message: `Erro de conexão Flespi: ${err.message || 'Falha de rede'}`
    };
  }
};

const getDeletedVehicleIds = (): Set<string> => {
  try {
    const raw = localStorage.getItem('gkd_deleted_vehicle_ids');
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return new Set(arr);
    }
  } catch (e) {}
  return new Set();
};

const addDeletedVehicleId = (id: string) => {
  try {
    const current = getDeletedVehicleIds();
    current.add(id);
    localStorage.setItem('gkd_deleted_vehicle_ids', JSON.stringify(Array.from(current)));
  } catch (e) {}
};

const removeDeletedVehicleId = (id: string) => {
  try {
    const current = getDeletedVehicleIds();
    if (current.has(id)) {
      current.delete(id);
      localStorage.setItem('gkd_deleted_vehicle_ids', JSON.stringify(Array.from(current)));
    }
  } catch (e) {}
};

export default function App() {
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  };
  const [vehicles, setVehicles] = useState<Vehicle[]>(() => {
    try {
      const deletedIds = getDeletedVehicleIds();
      const cached = localStorage.getItem('app_vehicles_cache');
      if (cached !== null) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const cleaned = sanitizeLegacyFakeMileage(
            parsed.filter((v: any) => v.type !== 'pessoa' && !deletedIds.has(v.id))
          );
          if (cleaned.length > 0) return cleaned;
        }
      }
      return DEFAULT_INITIAL_VEHICLES.filter(v => !deletedIds.has(v.id));
    } catch (e) {
      return DEFAULT_INITIAL_VEHICLES;
    }
  });
  const [editingVehicle, setEditingVehicle] = useState<Vehicle | null>(null);
  const [activeModule, setActiveModuleState] = useState<string>(() => {
    try {
      localStorage.removeItem('gkd_active_module');
    } catch (e) {}
    return 'rastreamento';
  });

  const setActiveModule = (mod: string) => {
    setActiveModuleState(mod);
    try {
      localStorage.setItem('gkd_active_module', mod);
    } catch (e) {}
  };
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showMessageModal, setShowMessageModal] = useState(false);
  const [selectedVehicleForMessage, setSelectedVehicleForMessage] = useState<Vehicle | null>(null);
  const [notificationPermission, setNotificationPermission] = useState<'granted' | 'denied' | 'prompt'>('prompt');

  useEffect(() => {
    const initNotifications = async () => {
      if (Capacitor.isNativePlatform()) {
        try {
          // 1. Request Permission
          const perm = await LocalNotifications.requestPermissions();
          setNotificationPermission(perm.display);

          // 2. Create Channel
          await LocalNotifications.createChannel({
            id: 'high_priority_alerts',
            name: 'Alertas de Urgência',
            description: 'Notificações de alta prioridade para o rastreador',
            importance: 5,
            visibility: 1,
            vibration: true,
            sound: 'default'
          });
        } catch (e) {}
      }
    };
    initNotifications();
  }, []);


  // Load cached vehicles initially
  useEffect(() => {
    try {
      const deletedIds = getDeletedVehicleIds();
      const cached = localStorage.getItem('app_vehicles_cache');
      if (cached !== null) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) {
          const cleaned = sanitizeLegacyFakeMileage(
            parsed.filter((v: any) => v.type !== 'pessoa' && !deletedIds.has(v.id))
          );
          setVehicles(cleaned);
        } else {
          setVehicles(DEFAULT_INITIAL_VEHICLES.filter(v => !deletedIds.has(v.id)));
        }
      } else {
        setVehicles(DEFAULT_INITIAL_VEHICLES.filter(v => !deletedIds.has(v.id)));
      }
    } catch (e) {
      const deletedIds = getDeletedVehicleIds();
      setVehicles(DEFAULT_INITIAL_VEHICLES.filter(v => !deletedIds.has(v.id)));
    }


  const unsubscribe = safeOnSnapshot(collection(db, 'cars'), (snapshot) => {
      if (!snapshot.docs) return;
      const deletedIds = getDeletedVehicleIds();
      if (snapshot.docs.length === 0) {
        setVehicles(prev => {
          const filteredPrev = prev.filter(v => !deletedIds.has(v.id));
          if (filteredPrev.length > 0) return filteredPrev;
          const cached = localStorage.getItem('app_vehicles_cache');
          if (cached !== null) return [];
          return DEFAULT_INITIAL_VEHICLES.filter(v => !deletedIds.has(v.id));
        });
        return;
      }
      
      console.log('Snapshot received:', snapshot.docs.length, 'docs');
      const vehiclesData = snapshot.docs.map(doc => {
        const data = doc.data();
        const lat = typeof data.lat === 'number' ? data.lat : -23.514971;
        const lng = typeof data.lng === 'number' ? data.lng : -46.548199;
        const totalMileage = typeof data.totalMileage === 'number' ? data.totalMileage : (Number(data.totalMileage) || 0);
        const dailyMileage = typeof data.dailyMileage === 'number' ? data.dailyMileage : (Number(data.dailyMileage) || 0);

        return {
          id: doc.id,
          ...data,
          totalMileage,
          dailyMileage,
          iconType: data.iconType || 'car',
          color: getVehicleDynamicColor(data),
          lat: lat,
          lng: lng,
          settings: {
            ...DEFAULT_VEHICLE_SETTINGS,
            ...(data.settings || {})
          }
        } as Vehicle;
      }).filter((v: any) => v.type !== 'pessoa' && !deletedIds.has(v.id));

      // Smart merge: Preserve active locally accumulated mileage and live telemetry
      setVehicles(prev => {
        if (!prev || prev.length === 0) return vehiclesData;
        return vehiclesData.map(remoteV => {
          const localV = prev.find(p => p.id === remoteV.id);
          if (localV) {
            const effectiveTotalMileage = Math.max(Number(remoteV.totalMileage) || 0, Number(localV.totalMileage) || 0);
            const effectiveDailyMileage = Math.max(Number(remoteV.dailyMileage) || 0, Number(localV.dailyMileage) || 0);
            const localHasNewerTelemetry =
              Boolean(localV.lastTelemetryTime) &&
              (!remoteV.lastTelemetryTime || localV.lastTelemetryTime >= remoteV.lastTelemetryTime);
            return {
              ...remoteV,
              lat: localHasNewerTelemetry && localV.lat ? localV.lat : remoteV.lat,
              lng: localHasNewerTelemetry && localV.lng ? localV.lng : remoteV.lng,
              heading: localHasNewerTelemetry && localV.heading !== undefined ? localV.heading : remoteV.heading,
              lastTelemetryTime: localHasNewerTelemetry ? localV.lastTelemetryTime : remoteV.lastTelemetryTime,
              totalMileage: effectiveTotalMileage,
              dailyMileage: effectiveDailyMileage,
              speed: localV.speed !== undefined && localV.status !== 'Offline' ? localV.speed : remoteV.speed,
              status: localV.status || remoteV.status,
              batteryLevel: localV.batteryLevel !== undefined ? localV.batteryLevel : remoteV.batteryLevel,
              externalVoltage: localV.externalVoltage !== undefined ? localV.externalVoltage : remoteV.externalVoltage,
              satellites: localV.satellites || remoteV.satellites,
              hdop: localV.hdop !== undefined ? localV.hdop : remoteV.hdop,
              flespiConnected: localV.flespiConnected !== undefined ? localV.flespiConnected : remoteV.flespiConnected
            };
          }
          return remoteV;
        });
      });

      try {
        localStorage.setItem('app_vehicles_cache', JSON.stringify(vehiclesData));
      } catch (e) {}
    }, (error) => {
      console.warn('Snapshot warning (using local/cached vehicles):', error);
    });
    return () => unsubscribe();
  }, []);

  // Cross-device sync helper for vehicle photos, plates, and names
  const resolveSyncApiBase = () => {
    if (typeof window === 'undefined') return '';
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return PUBLIC_APP_URL.replace(/\/+$/, '');
    }
    return '';
  };

  const pushFleetProfilesToServer = async (list: Vehicle[]) => {
    try {
      const payload = list
        .filter((v) => v && (v.photoUrl || v.licensePlate || v.name || v.settings?.isBlocked || v.settings?.odometerCalibrated || (v.totalMileage ?? 0) > 0))
        .map((v) => ({
          id: v.id,
          trackerNumber: v.trackerNumber || '',
          name: v.name,
          licensePlate: v.licensePlate || '',
          photoUrl: v.photoUrl || '',
          isBlocked: Boolean(v.settings?.isBlocked),
          totalMileage: typeof v.totalMileage === 'number' ? v.totalMileage : 0,
          dailyMileage: typeof v.dailyMileage === 'number' ? v.dailyMileage : 0,
          settings: v.settings || {},
          iconType: v.iconType || 'car',
          color: v.color || '#16a34a'
        }));
      if (payload.length === 0) return;

      const apiBase = resolveSyncApiBase();
      const url = `${apiBase}/api/fleet-sync`;
      if (Capacitor.isNativePlatform()) {
        await CapacitorHttp.post({
          url,
          headers: { 'Content-Type': 'application/json' },
          data: { vehicles: payload }
        });
      } else {
        await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ vehicles: payload })
        });
      }
    } catch {}
  };

  // On boot: push local profiles if present, and pull any synced profiles from server
  useEffect(() => {
    let active = true;
    const syncOnBoot = async () => {
      try {
        const hasLocalMedia = vehicles.some((v) => Boolean(v.photoUrl) || Boolean(v.settings?.isBlocked) || Boolean(v.settings?.odometerCalibrated));
        if (hasLocalMedia) {
          await pushFleetProfilesToServer(vehicles);
        }

        const apiBase = resolveSyncApiBase();
        const url = `${apiBase}/api/fleet-sync`;
        let remoteList: any[] = [];
        if (Capacitor.isNativePlatform()) {
          const res = await CapacitorHttp.get({ url });
          remoteList = Array.isArray(res.data?.vehicles) ? res.data.vehicles : [];
        } else {
          const res = await fetch(url);
          if (res.ok) {
            const data = await res.json();
            remoteList = Array.isArray(data?.vehicles) ? data.vehicles : [];
          }
        }

        if (!active || remoteList.length === 0) return;
        setVehicles((prev) => {
          let changed = false;
          const next = prev.map((localV) => {
            const match = remoteList.find(
              (r) =>
                (r.id && r.id === localV.id) ||
                (r.trackerNumber && localV.trackerNumber && String(r.trackerNumber) === String(localV.trackerNumber))
            );
            if (!match) return localV;
            const nextPhoto = localV.photoUrl || match.photoUrl || '';
            const nextPlate =
              localV.licensePlate && localV.licensePlate !== 'BRA-2E19' && localV.licensePlate !== 'XYZ-8G54'
                ? localV.licensePlate
                : match.licensePlate || localV.licensePlate;
            const remoteBlocked = match.isBlocked !== undefined ? Boolean(match.isBlocked) : Boolean(match.settings?.isBlocked);
            const localBlocked = Boolean(localV.settings?.isBlocked);
            const nextBlocked = remoteBlocked || localBlocked;

            const remoteCalibrated = Boolean(match.settings?.odometerCalibrated);
            const localCalibrated = Boolean(localV.settings?.odometerCalibrated);
            const remoteBaseTs = Number(match.settings?.odometerBaseTs || 0);
            const localBaseTs = Number(localV.settings?.odometerBaseTs || 0);
            const useRemoteOdometer = remoteCalibrated && (!localCalibrated || remoteBaseTs > localBaseTs);

            const nextSettings = {
              ...(localV.settings || {}),
              isBlocked: nextBlocked,
              ...(useRemoteOdometer ? {
                odometerCalibrated: true,
                odometerBaseKm: match.settings?.odometerBaseKm,
                odometerBaseTs: match.settings?.odometerBaseTs,
                initialMileageMeters: match.settings?.initialMileageMeters
              } : {})
            };

            const nextTotalMileage = useRemoteOdometer && typeof match.totalMileage === 'number'
              ? match.totalMileage
              : localV.totalMileage;

            if (
              nextPhoto !== (localV.photoUrl || '') ||
              nextPlate !== localV.licensePlate ||
              nextBlocked !== localBlocked ||
              useRemoteOdometer
            ) {
              changed = true;
              return {
                ...localV,
                photoUrl: nextPhoto || undefined,
                licensePlate: nextPlate,
                totalMileage: nextTotalMileage,
                settings: nextSettings
              };
            }
            return localV;
          });
          if (changed) {
            try {
              localStorage.setItem('app_vehicles_cache', JSON.stringify(next));
            } catch {}
            return next;
          }
          return prev;
        });
      } catch {}
    };
    syncOnBoot();
    return () => { active = false; };
  }, []);

  const handleUpdateVehicle = async (updatedVehicle: Vehicle, onSuccess?: (saved: Vehicle) => void) => {
    console.log('handleUpdateVehicle called with:', updatedVehicle);
    const validName = updatedVehicle.name && updatedVehicle.name.trim() ? updatedVehicle.name.trim() : 'Veículo Cadastrado';
    const vehicleToSave = { ...updatedVehicle, name: validName };

    if (vehicleToSave.id && vehicleToSave.id !== 'new') {
      removeDeletedVehicleId(vehicleToSave.id);
    }

    // Optimistic UI updates - Instant response
    setVehicles(prev => {
      const exists = prev.some(v => v.id === vehicleToSave.id);
      const next = exists
        ? prev.map(v => v.id === vehicleToSave.id ? vehicleToSave : v)
        : [vehicleToSave, ...prev];
      try {
        localStorage.setItem('app_vehicles_cache', JSON.stringify(next));
      } catch (e) {}
      pushFleetProfilesToServer(next);
      return next;
    });

    if (onSuccess) onSuccess(vehicleToSave);

    // Sync with Firestore asynchronously
    try {
      if (vehicleToSave.id === 'new') {
        console.log('Adding new vehicle to Firestore...');
        const newVehiclePayload = cleanFirestoreData({
          name: vehicleToSave.name,
          color: vehicleToSave.color || '#3b82f6',
          photoUrl: vehicleToSave.photoUrl || '',
          iconType: vehicleToSave.iconType || 'car',
          licensePlate: vehicleToSave.licensePlate || '',
          status: vehicleToSave.status || 'IgnitionOff',
          trackerNumber: vehicleToSave.trackerNumber || '',
          phoneNumber: vehicleToSave.phoneNumber || '',
          lat: vehicleToSave.lat || (-23.5505 + (Math.random() - 0.5) * 0.05),
          lng: vehicleToSave.lng || (-46.6333 + (Math.random() - 0.5) * 0.05),
          speed: vehicleToSave.speed || 0,
          fuel: 100,
          sharpTurns: 0,
          harshBraking: 0,
          totalMileage: typeof vehicleToSave.totalMileage === 'number' ? vehicleToSave.totalMileage : (Number(vehicleToSave.totalMileage) || 0),
          dailyMileage: typeof vehicleToSave.dailyMileage === 'number' ? vehicleToSave.dailyMileage : (Number(vehicleToSave.dailyMileage) || 0),
          commandQueue: vehicleToSave.commandQueue || [],
          insideGeofences: vehicleToSave.insideGeofences || [],
          settings: vehicleToSave.settings || {}
        });
        const docRef = await safeAddDoc(collection(db, 'cars'), newVehiclePayload);
        console.log('Added successfully with ID:', docRef.id);
        const saved = { ...vehicleToSave, id: docRef.id };
        setVehicles(prev => {
          const next = prev.map(v => v.id === 'new' ? saved : v);
          try {
            localStorage.setItem('app_vehicles_cache', JSON.stringify(next));
          } catch (e) {}
          return next;
        });
      } else {
        console.log('Updating existing vehicle in Firestore...');
        const vehicleRef = doc(db, 'cars', vehicleToSave.id);
        const updateData: any = cleanFirestoreData({
          name: vehicleToSave.name,
          color: vehicleToSave.color || '#3b82f6',
          photoUrl: vehicleToSave.photoUrl || '',
          iconType: vehicleToSave.iconType || 'car',
          licensePlate: vehicleToSave.licensePlate || '',
          status: vehicleToSave.status || 'Offline',
          trackerNumber: vehicleToSave.trackerNumber || '',
          phoneNumber: vehicleToSave.phoneNumber || '',
          lat: vehicleToSave.lat || 0,
          lng: vehicleToSave.lng || 0,
          totalMileage: typeof vehicleToSave.totalMileage === 'number' ? vehicleToSave.totalMileage : (Number(vehicleToSave.totalMileage) || 0),
          dailyMileage: typeof vehicleToSave.dailyMileage === 'number' ? vehicleToSave.dailyMileage : (Number(vehicleToSave.dailyMileage) || 0),
          commandQueue: vehicleToSave.commandQueue || [],
          insideGeofences: vehicleToSave.insideGeofences || [],
          settings: vehicleToSave.settings || {}
        });
        await safeUpdateDoc(vehicleRef, updateData);
        console.log('Updated successfully in Firestore');
      }
    } catch (error) {
      console.warn('Firestore update warning (using local state):', error);
    }
  };

  const handleDeleteVehicle = async (vehicleId: string) => {
    console.log('Attempting to delete vehicle with ID:', vehicleId);
    if (!vehicleId) {
      console.error('No vehicle ID provided for deletion');
      return;
    }

    // 1. Mark as deleted and remove from UI & cache immediately (optimistic update)
    addDeletedVehicleId(vehicleId);
    setVehicles(prev => {
      const next = prev.filter(v => v.id !== vehicleId);
      try {
        localStorage.setItem('app_vehicles_cache', JSON.stringify(next));
      } catch (e) {}
      return next;
    });
    setEditingVehicle(null);
    showToast('🗑️ Veículo excluído com sucesso!');

    // 2. Delete from Firestore asynchronously if enabled
    try {
      await safeDeleteDoc(doc(db, 'cars', vehicleId));
      console.log('Vehicle deleted from Firestore successfully');
    } catch (error) {
      console.warn('Warning deleting vehicle from Firestore (already removed locally):', error);
    }
  };

  return (
    <>
      {toastMessage && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-[9999] w-[90vw] max-w-md bg-white/90 backdrop-blur-2xl px-4 py-3 rounded-[26px] shadow-[0_8px_30px_rgb(0,0,0,0.12)] border border-white/40 flex items-center gap-3 animate-fadeIn">
          {/* Native Style App Icon */}
          <div className="w-10 h-10 bg-white rounded-[14px] shadow-sm border border-gray-200 flex items-center justify-center shrink-0 overflow-hidden p-0.5">
            <img src="/assets/aistudio/IMG-20261024-WA0125_4a3e8485.jpg" alt="GKD Mobility" className="w-full h-full object-contain rounded-lg" />
          </div>
          
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-black text-gray-900 tracking-tight">GKD Mobility</span>
              <span className="text-[10px] font-medium text-gray-400">agora</span>
            </div>
            <p className="text-[12px] text-gray-600 leading-tight truncate mt-0.5">{toastMessage}</p>
          </div>
          
          {/* Subtle expand handle for native feel */}
          <div className="shrink-0 ml-1">
            <svg className="w-4 h-4 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 9l-7 7-7-7" />
            </svg>
          </div>
        </div>
      )}
      <APIProvider apiKey={API_KEY || ''} version="weekly">
        <AppContent showToast={showToast} 
           sidebarOpen={sidebarOpen} 
           setSidebarOpen={setSidebarOpen} 
           activeModule={activeModule} 
           setActiveModule={setActiveModule} 
           vehicles={vehicles}
           setVehicles={setVehicles}
           setEditingVehicle={setEditingVehicle}
           editingVehicle={editingVehicle}
           handleUpdateVehicle={handleUpdateVehicle}
           handleDeleteVehicle={handleDeleteVehicle}
        />
      </APIProvider>
    </>
  );
}

function AppContent({showToast, sidebarOpen, setSidebarOpen, activeModule, setActiveModule, vehicles: allVehicles, setVehicles, setEditingVehicle, editingVehicle, handleUpdateVehicle, handleDeleteVehicle}: any) {
  const isCarBrowserMode = React.useMemo(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return (
      window.location.pathname === '/c' ||
      params.has('c') ||
      params.get('c') === '1' ||
      params.get('mode') === 'carplay' ||
      params.get('mode') === 'cockpit' ||
      params.get('mode') === 'car' ||
      params.get('car') === '1' ||
      params.get('cockpit') === '1' ||
      params.get('multimidia') === '1' ||
      params.get('painel') === 'carro' ||
      params.get('frota') === '1'
    );
  }, []);

  const [showCarBrowserModal, setShowCarBrowserModal] = useState(false);

  const [sharedTrackingParams, setSharedTrackingParams] = useState<{
    token: string;
    vehicleId: string;
    imei: string;
    name: string;
    plate: string;
    color: string;
    iconType: string;
    lat: number;
    lng: number;
    expH: string;
  } | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    // In car browser / multimídia mode, do NOT restrict to a single vehicle: track entire fleet!
    if (
      window.location.pathname === '/c' ||
      params.has('c') ||
      params.get('c') === '1' ||
      params.get('mode') === 'carplay' ||
      params.get('mode') === 'cockpit' ||
      params.get('mode') === 'car' ||
      params.get('car') === '1' ||
      params.get('cockpit') === '1' ||
      params.get('multimidia') === '1' ||
      params.get('painel') === 'carro' ||
      params.get('frota') === '1'
    ) {
      return null;
    }
    const trackToken = params.get('t') || params.get('trackToken');
    const vehicleId = params.get('v') || params.get('vehicleId');
    if (!trackToken && !vehicleId) return null;
    return {
      token: trackToken || '',
      vehicleId: vehicleId || '',
      imei: params.get('imei') || '',
      name: params.get('vName') || 'Veículo Rastreado',
      plate: params.get('vPlate') || '',
      color: params.get('vColor') || '#2563eb',
      iconType: params.get('vIcon') || 'car',
      lat: Number(params.get('vLat')) || -23.514971,
      lng: Number(params.get('vLng')) || -46.548199,
      expH: params.get('expH') || '2'
    };
  });

  useEffect(() => {
    if (!sharedTrackingParams?.token || sharedTrackingParams.vehicleId) return;
    let active = true;
    safeGetDoc(doc(db, 'tracking_links', sharedTrackingParams.token))
      .then((snap) => {
        if (!active || !snap.exists()) return;
        const data = snap.data() as any;
        setSharedTrackingParams((prev) => prev ? {
          ...prev,
          vehicleId: String(data.vehicleId || prev.vehicleId || ''),
          imei: String(data.trackerNumber || prev.imei || ''),
          name: String(data.vehicleName || prev.name || 'Veículo Rastreado'),
          plate: String(data.licensePlate || prev.plate || ''),
          color: String(data.color || prev.color || '#2563eb'),
          iconType: String(data.iconType || prev.iconType || 'car'),
          lat: Number(data.lat) || prev.lat,
          lng: Number(data.lng) || prev.lng
        } : prev);
      })
      .catch((err) => console.warn('Short tracking link resolve warning:', err));
    return () => { active = false; };
  }, [sharedTrackingParams?.token, sharedTrackingParams?.vehicleId]);

  const isPublicSingleView = Boolean(sharedTrackingParams);
  const isPublicView = isPublicSingleView || isCarBrowserMode;

  const [linkAccessState, setLinkAccessState] = useState<'allowed' | 'checking' | 'revoked'>(() =>
    isPublicView ? 'checking' : 'allowed'
  );
  const linkAccessRef = useRef(linkAccessState);
  linkAccessRef.current = linkAccessState;

  useEffect(() => {
    if (!isPublicView) {
      setLinkAccessState('allowed');
      return;
    }

    let active = true;
    const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
    const targetId = isCarBrowserMode
      ? 'all'
      : (sharedTrackingParams?.vehicleId || params.get('v') || params.get('vehicleId') || '');
    const imei = isCarBrowserMode
      ? ''
      : (sharedTrackingParams?.imei || params.get('imei') || '');
    const token =
      params.get('r') ||
      sharedTrackingParams?.token ||
      params.get('t') ||
      params.get('trackToken') ||
      '';

    const verifyAccess = async () => {
      const res = await validateActiveLink({ targetId, imei, token });
      if (!active) return;
      if (!res.valid) {
        setLinkAccessState('revoked');
        linkAccessRef.current = 'revoked';
      } else if (linkAccessRef.current !== 'revoked') {
        setLinkAccessState('allowed');
        linkAccessRef.current = 'allowed';
      }
    };

    verifyAccess();
    const checkInterval = setInterval(verifyAccess, 8000);
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        verifyAccess();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      active = false;
      clearInterval(checkInterval);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [isPublicView, isCarBrowserMode, sharedTrackingParams?.vehicleId, sharedTrackingParams?.imei, sharedTrackingParams?.token]);

  // Filter vehicles strictly to the single shared vehicle when opened via a tracking link
  const vehicles: Vehicle[] = (() => {
    if (!sharedTrackingParams) return allVehicles;
    const matched = (allVehicles as Vehicle[]).filter(v =>
      (sharedTrackingParams.vehicleId && v.id === sharedTrackingParams.vehicleId) ||
      (sharedTrackingParams.imei && v.trackerNumber && String(v.trackerNumber) === String(sharedTrackingParams.imei))
    );
    if (matched.length > 0) {
      return [matched[0]];
    }
    return [{
      id: sharedTrackingParams.vehicleId || 'shared-vehicle',
      name: sharedTrackingParams.name,
      licensePlate: sharedTrackingParams.plate,
      trackerNumber: sharedTrackingParams.imei,
      color: sharedTrackingParams.color,
      iconType: sharedTrackingParams.iconType as any,
      status: 'IgnitionOff',
      lat: sharedTrackingParams.lat,
      lng: sharedTrackingParams.lng,
      speed: 0,
      fuel: 100,
      sharpTurns: 0,
      harshBraking: 0,
      totalMileage: 0,
      dailyMileage: 0,
      settings: { ...DEFAULT_VEHICLE_SETTINGS }
    }];
  })();

  const [geofences, setGeofences] = useState<Geofence[]>([]);
  const [isCreatingGeofence, setIsCreatingGeofence] = useState(false);
  const [newGeofenceCenter, setNewGeofenceCenter] = useState<{lat: number, lng: number} | null>(null);
  const [sharingVehicle, setSharingVehicle] = useState<Vehicle | null>(null);

  const [showVersionModal, setShowVersionModal] = useState(false);
  const [showBatteryOptimizationModal, setShowBatteryOptimizationModal] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [activeEntityTab, setActiveEntityTab] = useState<'pessoas' | 'carros'>('pessoas');
  const [selectedVehicle, setSelectedVehicle] = useState<Vehicle | null>(() => {
    return isPublicSingleView && vehicles.length === 1 ? vehicles[0] : null;
  });
  const [selectedVehicleIds, setSelectedVehicleIds] = useState<string[]>(() => {
    return isPublicSingleView && vehicles.length === 1 ? [vehicles[0].id] : [];
  });
  const [isMultiSelectMode, setIsMultiSelectMode] = useState<boolean>(false);

  useEffect(() => {
    if (isPublicSingleView && vehicles.length === 1 && vehicles[0]?.id) {
      if (selectedVehicle?.id !== vehicles[0].id) {
        setSelectedVehicle(vehicles[0]);
        setSelectedVehicleIds([vehicles[0].id]);
      }
    }
  }, [isPublicSingleView, vehicles, selectedVehicle?.id]);

  const handleSelectVehicle = (v: Vehicle | null) => {
    setSelectedVehicle(v);
    if (v) {
      setSelectedVehicleIds([v.id]);
    } else {
      setSelectedVehicleIds([]);
    }
  };

  const handleToggleVehicleSelection = (id: string) => {
    setSelectedVehicleIds(prev => {
      let next: string[];
      if (prev.includes(id)) {
        next = prev.filter(vId => vId !== id);
      } else {
        next = [...prev, id];
      }
      if (next.length === 1) {
        const v = vehicles.find(veh => veh.id === next[0]) || null;
        setSelectedVehicle(v);
      } else {
        setSelectedVehicle(null);
      }
      return next;
    });
  };

  const handleSelectAllVehicles = () => {
    const allIds = vehicles.map(v => v.id);
    setSelectedVehicleIds(allIds);
    setSelectedVehicle(null);
  };

  const handleClearVehicleSelection = () => {
    setSelectedVehicleIds([]);
    setSelectedVehicle(null);
  };
  const [modalMode, setModalMode] = useState<'details' | 'position' | 'settings' | 'data' | 'emergency' | null>(null);
  const [photoViewerUrl, setPhotoViewerUrl] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isCommunicating, setIsCommunicating] = useState(false);
  const [communicationSuccess, setCommunicationSuccess] = useState(false);

  // Force Map view only for shared tracking links or car browser mode
  useEffect(() => {
    if ((isPublicSingleView || isCarBrowserMode) && activeModule !== 'rastreamento') {
      setActiveModule('rastreamento');
    }
  }, [isPublicSingleView, isCarBrowserMode, activeModule, setActiveModule]);
  const [recordingPoints, setRecordingPoints] = useState<RoutePoint[]>([]);
  const [isRecording, setIsRecording] = useState(false);
  const [activeRoute, setActiveRoute] = useState<SavedRoute | null>(null);
  const [mapFilter, setMapFilter] = useState<'pessoas' | 'carros' | 'ambos'>('pessoas');
  const [isRouteManagerOpen, setIsRouteManagerOpen] = useState(false);
  const [playbackIndex, setPlaybackIndex] = useState<number | null>(null);
  const [isPlayingPlayback, setIsPlayingPlayback] = useState(false);
  const [isAlarmTesting, setIsAlarmTesting] = useState(false);
  const [flespiError, setFlespiError] = useState<string | null>(null);
  const [timelineDate, setTimelineDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);

  const handleOpenDirectTimeline = async (v?: Vehicle | null, dateOverride?: string) => {
    const targetVehicle = v || selectedVehicle || vehicles[0];
    if (!targetVehicle) return;

    const chosenDate = dateOverride || timelineDate || new Date().toISOString().split('T')[0];
    setTimelineDate(chosenDate);
    setSelectedVehicle(targetVehicle);
    setActiveModule('rastreamento');
    setSidebarOpen(false);
    setEditingVehicle(null);
    setModalMode(null);

    const [year, month, day] = chosenDate.split('-').map(Number);
    const startDate = new Date(year, month - 1, day, 0, 0, 0, 0);
    const endDate = new Date(year, month - 1, day, 23, 59, 59, 999);
    const startTs = Math.floor(startDate.getTime() / 1000);
    const endTs = Math.floor(endDate.getTime() / 1000);

    let points: RoutePoint[] | null = null;
    if (targetVehicle.trackerNumber) {
      points = await fetchFlespiHistory(targetVehicle.trackerNumber, startTs, endTs, false);
    }

    if (!points || points.length === 0) {
      const [y, m, d] = chosenDate.split('-');
      const formattedDate = `${d}/${m}/${y}`;
      showToast(`ℹ️ Nenhum deslocamento registrado no rastreador para ${targetVehicle.name} em ${formattedDate}.`);
      return;
    }

    let distKm = 0;
    for (let k = 0; k < points.length - 1; k++) {
      distKm += calculateDistanceKm(points[k].lat, points[k].lng, points[k + 1].lat, points[k + 1].lng);
    }

    const [y, m, d] = chosenDate.split('-');
    const formattedDate = `${d}/${m}/${y}`;

    const routeObj: SavedRoute = {
      id: `timeline-${chosenDate}-${targetVehicle.id}`,
      name: `${targetVehicle.name} (${formattedDate})`,
      vehicleId: targetVehicle.id,
      vehicleName: targetVehicle.name,
      distanceKm: Number(distKm.toFixed(1)),
      createdAt: new Date().toISOString(),
      points: points,
      notes: `Linha do tempo diária em ${chosenDate}`
    };

    setActiveRoute(routeObj);
    setPlaybackIndex(0);
    setIsPlayingPlayback(false);
    showToast(`⏱️ Linha do Tempo (${formattedDate}) aberta no mapa!`);
  };

  const [notificationPermissionStatus, setNotificationPermissionStatus] = useState<string>(() => {
    if (Capacitor.isNativePlatform()) return 'prompt';
    return typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default';
  });
  const [emergencySelector, setEmergencySelector] = useState<{
    show: boolean;
    deviceName?: string;
    phoneNumber?: string;
  } | null>(null);
  const [dualDispatchData, setDualDispatchData] = useState<{
    isOpen: boolean;
    commandName: string;
    smsCommand: string;
    phoneNumber: string;
    vehicleName: string;
    flespiStatus?: string;
    flespiQueued?: boolean;
    deviceId?: number;
    queuedCount?: number;
  } | null>(null);
  const [selectedVehicleForMessage, setSelectedVehicleForMessage] = useState<Vehicle | null>(null);
  const [showMessageModal, setShowMessageModal] = useState<boolean>(false);
  const [actionConfirm, setActionConfirm] = useState<{
    isOpen: boolean;
    actionId: string;
    title: string;
    badge: string;
    badgeColor: string;
    icon: string;
    description: string;
    howItWorks: string;
    warningNote?: string;
    confirmLabel: string;
    confirmColor: string;
    onConfirm: () => void;
    vehicle: Vehicle;
  } | null>(null);

  const executeAction = (actionId: string, vehicle: Vehicle) => {
    const identifier = vehicle.name || vehicle.licensePlate || 'Veículo';
    const pwd = vehicle.settings?.smsPassword || '123456';
    const phoneVal = vehicle.phoneNumber || vehicle.trackerNumber || '';

    if (actionId === 'block_now') {
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
      try {
        const alertMap = JSON.parse(localStorage.getItem('gkd_blocked_start_alerts_v1') || '{}');
        alertMap[vehicle.id] = { eventTs: Math.floor(Date.now() / 1000), wallMs: Date.now() };
        localStorage.setItem('gkd_blocked_start_alerts_v1', JSON.stringify(alertMap));
        lastBlockedAlertRef.current[vehicle.id] = alertMap[vehicle.id];
      } catch {}
      const updated = {
        ...vehicle,
        status: 'Stopped' as const,
        speed: 0,
        settings: {
          ...vehicle.settings,
          isBlocked: true,
          pendingBlock: false
        }
      };
      setEditingVehicle(updated);
      handleUpdateVehicle(updated);

      setDualDispatchData({
        isOpen: true,
        commandName: 'Bloqueio Imediato (Corte)',
        smsCommand: `stop${pwd}`,
        phoneNumber: phoneVal,
        vehicleName: identifier,
        flespiStatus: 'Transmitindo comando de bloqueio para o rastreador via GPRS...',
        flespiQueued: true
      });

      sendFlespiCommand(vehicle.trackerNumber || vehicle.name, `stop${pwd}`, vehicle.name).then((res) => {
        if (res && res.success) {
          showToast(`🚨 Bloqueio enviado via GPRS para ${identifier}! ${res.immediateSuccess ? '⚡ Executado no aparelho!' : `(${res.queuedCount} comandos na fila de transmissão)`}`);
          setDualDispatchData(prev => prev ? {
            ...prev,
            flespiStatus: res.message,
            flespiQueued: true,
            deviceId: res.deviceId,
            queuedCount: res.queuedCount
          } : null);
        } else {
          showToast(`⚠️ GPRS: ${res?.message || 'Falha ao conectar'}. Envie por SMS/WhatsApp abaixo.`);
          setDualDispatchData(prev => prev ? {
            ...prev,
            flespiStatus: `Falha GPRS (${res?.message || 'Não entregue'}). Envie via SMS/WhatsApp para acionamento garantido.`,
            flespiQueued: false
          } : null);
        }
      });

      addNotification({
        title: '🚨 Bloqueio Imediato Executado',
        message: `Comando de corte de combustível ativado com sucesso para ${identifier}.`,
        type: 'command',
        severity: 'critical',
        vehicleName: identifier
      });
    } else if (actionId === 'safe_block') {
      const isMovingOrOn = (vehicle.status === 'Moving' || vehicle.status === 'IgnitionOn' || (vehicle.speed || 0) > 2);
      if (isMovingOrOn) {
        const updated = {
          ...vehicle,
          settings: {
            ...vehicle.settings,
            pendingBlock: true
          }
        };
        setEditingVehicle(updated);
        handleUpdateVehicle(updated);
        addNotification({
          title: '🛡️ Bloqueio Seguro Programado',
          message: `O veículo ${identifier} está em movimento ou com a ignição ligada. O corte será acionado automaticamente assim que o motor for desligado ou o veículo parar.`,
          type: 'command',
          severity: 'warning',
          vehicleId: vehicle.id,
          vehicleName: identifier
        });
        showToast(`🛡️ Bloqueio Seguro agendado para (${identifier})!`);
      } else {
        try {
          const alertMap = JSON.parse(localStorage.getItem('gkd_blocked_start_alerts_v1') || '{}');
          alertMap[vehicle.id] = { eventTs: Math.floor(Date.now() / 1000), wallMs: Date.now() };
          localStorage.setItem('gkd_blocked_start_alerts_v1', JSON.stringify(alertMap));
          lastBlockedAlertRef.current[vehicle.id] = alertMap[vehicle.id];
        } catch {}
        const updated = {
          ...vehicle,
          status: 'Stopped' as const,
          speed: 0,
          settings: {
            ...vehicle.settings,
            isBlocked: true,
            pendingBlock: false
          }
        };
        setEditingVehicle(updated);
        handleUpdateVehicle(updated);

        sendFlespiCommand(vehicle.trackerNumber || vehicle.name, `stop${pwd}`, vehicle.name).then((res) => {
          if (res && res.success) {
            showToast(`🔒 Veículo ${identifier} bloqueado via GPRS! (${res.queuedCount} comandos na fila)`);
          }
        });

        addNotification({
          title: '🔒 Bloqueio Efetuado',
          message: `O veículo ${identifier} já está desligado. Corte de combustível aplicado imediatamente.`,
          type: 'command',
          severity: 'critical',
          vehicleId: vehicle.id,
          vehicleName: identifier
        });
        showToast(`🔒 Veículo ${identifier} bloqueado com sucesso!`);
      }
    } else if (actionId === 'unblock') {
      const updated = {
        ...vehicle,
        status: 'IgnitionOff' as const,
        commandQueue: [],
        settings: {
          ...vehicle.settings,
          isBlocked: false,
          pendingBlock: false
        }
      };
      setEditingVehicle(updated);
      handleUpdateVehicle(updated);

      // Limpeza direta no Firestore e memória para evitar reativação do corte
      try {
        if (vehicle.id && vehicle.id !== 'new') {
          safeUpdateDoc(doc(db, 'cars', vehicle.id), {
            'settings.isBlocked': false,
            'settings.pendingBlock': false
          }).catch(() => {});
        }
      } catch (e) {}

      setDualDispatchData({
        isOpen: true,
        commandName: 'Restabelecer Combustível (Duplo Envio ⚡)',
        smsCommand: `resume${pwd}`,
        phoneNumber: phoneVal,
        vehicleName: identifier,
        flespiStatus: '⚡ DUPLO ENVIO ATIVO: Transmitindo Onda 1 imediata + Onda 2 de reforço em 2 segundos via GPRS...',
        flespiQueued: true
      });

      sendFlespiCommand(vehicle.trackerNumber || vehicle.name, `resume${pwd}`, vehicle.name).then((res) => {
        if (res && res.success) {
          showToast(`⚡ Duplo envio de restabelecimento transmitido via GPRS para ${identifier}! Relé religado.`);
          setDualDispatchData(prev => prev ? {
            ...prev,
            flespiStatus: `✅ Onda 1 entregue com sucesso! (${res.queuedCount} formatos Coban). Onda 2 de reforço disparada automaticamente para garantir o religamento total do relé.`,
            flespiQueued: true,
            deviceId: res.deviceId,
            queuedCount: res.queuedCount
          } : null);
        } else {
          showToast(`⚠️ GPRS: ${res?.message || 'Falha ao conectar'}. Envie por SMS/WhatsApp abaixo.`);
          setDualDispatchData(prev => prev ? {
            ...prev,
            flespiStatus: `Falha GPRS (${res?.message || 'Não entregue'}). Envie via SMS/WhatsApp para liberação imediata.`,
            flespiQueued: false
          } : null);
        }
      });

      addNotification({
        title: '⚡ Combustível Restabelecido (Duplo Envio)',
        message: `Comando de restabelecimento com duplo envio transmitido para ${identifier}. Relé religado e motor liberado para dar partida.`,
        type: 'command',
        severity: 'info',
        vehicleName: identifier
      });
    } else if (actionId === 'alarm') {
      const isOfflineOrOff = vehicle.status === 'NoBattery' || vehicle.status === 'Offline';
      if (isOfflineOrOff) {
        const newQueue = [...(vehicle.commandQueue || []), { id: Date.now().toString(), name: 'Tocar Alarme', timestamp: new Date().toLocaleTimeString() }];
        const updated = { ...vehicle, commandQueue: newQueue };
        setEditingVehicle(updated);
        handleUpdateVehicle(updated);
        showToast(`⏳ Alarme adicionado à Fila de Espera (${identifier}).`);
      } else {
        sendFlespiCommand(vehicle.trackerNumber, `sound${pwd}`);
        addNotification({
          title: '🔊 Alarme Sonoro Disparado',
          message: `Sirene/buzina remota acionada em ${identifier}.`,
          type: 'command',
          severity: 'warning',
          vehicleName: identifier
        });
        showToast(`🔊 Comando de alarme disparado para (${identifier})!`);
      }
      setDualDispatchData({
        isOpen: true,
        commandName: 'Tocar Alarme',
        smsCommand: `sound${pwd}`,
        phoneNumber: phoneVal,
        vehicleName: identifier
      });
    } else if (actionId === 'reboot') {
      sendFlespiCommand(vehicle.trackerNumber, `reset${pwd}`);
      addNotification({
        title: '🔄 Reiniciando Rastreador',
        message: `Comando de reinicialização de sistema/4G enviado para ${identifier}.`,
        type: 'command',
        severity: 'info',
        vehicleName: identifier
      });
      showToast(`🔄 Comando de reinicialização enviado para (${identifier})!`);
      setDualDispatchData({
        isOpen: true,
        commandName: 'Reiniciar Sistema',
        smsCommand: `reset${pwd}`,
        phoneNumber: phoneVal,
        vehicleName: identifier
      });
    } else if (actionId === 'shutdown') {
      sendFlespiCommand(vehicle.trackerNumber, `sleep${pwd}`);
      const updated = { ...vehicle, status: 'IgnitionOff' as const };
      setEditingVehicle(updated);
      handleUpdateVehicle(updated);
      addNotification({
        title: '🔌 Rastreador em Modo Repouso',
        message: `Aparelho ${identifier} colocado em modo de espera/repouso.`,
        type: 'command',
        severity: 'info',
        vehicleName: identifier
      });
      showToast(`🔌 Rastreador em modo repouso (${identifier})!`);
      setDualDispatchData({
        isOpen: true,
        commandName: 'Suspender Rastreador',
        smsCommand: `sleep${pwd}`,
        phoneNumber: phoneVal,
        vehicleName: identifier
      });
    }
  };

  const openActionConfirm = (actionId: string, vehicle: Vehicle) => {
    const identifier = vehicle.name || vehicle.licensePlate || 'Veículo';
    const speed = vehicle.speed || 0;
    const isMoving = vehicle.status === 'Moving' || speed > 2;

    switch (actionId) {
      case 'block_now':
        setActionConfirm({
          isOpen: true,
          actionId,
          title: 'Bloqueio Imediato (Corte de Combustível)',
          badge: 'EMERGÊNCIA / ROUBO',
          badgeColor: 'bg-red-100 text-red-800 border-red-300',
          icon: '🔒',
          description: 'Corta instantaneamente o fornecimento de combustível ou ignição através do relé elétrico do rastreador.',
          howItWorks: 'O motor morrerá de imediato assim que o rastreador receber o sinal. O veículo não poderá dar partida até que você execute o comando de desbloqueio.',
          warningNote: isMoving
            ? `⚠️ ATENÇÃO: O veículo está em movimento (${speed} km/h)! Cortar o combustível agora fará o motor apagar em trânsito. Se o veículo estiver em alta velocidade em via expressa, considere usar o 'Bloqueio Seguro' para aguardar a parada.`
            : '✅ O veículo está parado / desligado. O bloqueio pode ser aplicado com total segurança.',
          confirmLabel: 'Confirmar Corte de Combustível Agora',
          confirmColor: 'bg-red-600 hover:bg-red-700 text-white',
          onConfirm: () => executeAction('block_now', vehicle),
          vehicle
        });
        break;

      case 'safe_block':
        setActionConfirm({
          isOpen: true,
          actionId,
          title: 'Bloqueio Seguro Anti-Acidente',
          badge: 'RECOMENDADO NA HORA DO PÂNICO',
          badgeColor: 'bg-amber-100 text-amber-900 border-amber-300',
          icon: '🛡️',
          description: 'Agenda o corte de combustível para o momento em que a ignição for desligada ou o carro parar.',
          howItWorks: 'O sistema monitora o veículo continuamente. Assim que o motor for desligado pelo condutor ou o veículo parar em segurança, o bloqueio do relé é ativado definitivamente, impedindo nova partida.',
          warningNote: '🛡️ Esta opção protege vidas contra colisões em alta velocidade e garante que o carro trave assim que for abandonado ou desligado.',
          confirmLabel: 'Confirmar Bloqueio Seguro',
          confirmColor: 'bg-amber-600 hover:bg-amber-700 text-white',
          onConfirm: () => executeAction('safe_block', vehicle),
          vehicle
        });
        break;

      case 'unblock':
        setActionConfirm({
          isOpen: true,
          actionId,
          title: 'Restabelecer Combustível & Desbloquear Motor',
          badge: 'DUPLO ENVIO DE SEGURANÇA ⚡',
          badgeColor: 'bg-emerald-100 text-emerald-800 border-emerald-300',
          icon: '⚡',
          description: 'Restaura a passagem de combustível e desativa o relé de bloqueio com Duplo Envio de sinal (2 ondas automáticas via GPRS).',
          howItWorks: 'Envia imediatamente a 1ª onda de liberação e, após 2 segundos, dispara uma 2ª onda de reforço para garantir o acionamento do relé físico mesmo se o rastreador estiver saindo do repouso. Limpa qualquer bloqueio agendado anterior.',
          warningNote: '✅ Libera a bomba de combustível instantaneamente e normaliza a linha 15 (ignição) para dar partida.',
          confirmLabel: 'Restabelecer Combustível Agora (Duplo Envio ⚡)',
          confirmColor: 'bg-emerald-600 hover:bg-emerald-700 text-white',
          onConfirm: () => executeAction('unblock', vehicle),
          vehicle
        });
        break;

      case 'alarm':
        setActionConfirm({
          isOpen: true,
          actionId,
          title: 'Disparar Alarme Sonoro / Sirene',
          badge: 'LOCALIZAÇÃO & DISSUASÃO',
          badgeColor: 'bg-blue-100 text-blue-800 border-blue-300',
          icon: '🔊',
          description: 'Aciona a sirene ou buzina conectada ao rastreador do veículo.',
          howItWorks: 'O aparelho emitirá alerta sonoro contínuo para ajudar a localizar o automóvel em pátios ou afugentar suspeitos.',
          confirmLabel: 'Disparar Alarme Agora',
          confirmColor: 'bg-blue-600 hover:bg-blue-700 text-white',
          onConfirm: () => executeAction('alarm', vehicle),
          vehicle
        });
        break;

      case 'reboot':
        setActionConfirm({
          isOpen: true,
          actionId,
          title: 'Reiniciar Rastreador (Reboot do Aparelho)',
          badge: 'MANUTENÇÃO DE SINAL',
          badgeColor: 'bg-indigo-100 text-indigo-800 border-indigo-300',
          icon: '🔄',
          description: 'Reinicia o hardware do rastreador e o modem de chip celular 4G/GPRS.',
          howItWorks: 'Reinicializa a busca de satélites GPS e restabelece a conexão de internet com a operadora celular. Nenhuma configuração salva é perdida.',
          warningNote: 'O aparelho pode demorar cerca de 30 a 60 segundos para restabelecer a conexão.',
          confirmLabel: 'Confirmar Reinicialização',
          confirmColor: 'bg-indigo-600 hover:bg-indigo-700 text-white',
          onConfirm: () => executeAction('reboot', vehicle),
          vehicle
        });
        break;

      case 'shutdown':
        setActionConfirm({
          isOpen: true,
          actionId,
          title: 'Suspender / Standby do Rastreador',
          badge: 'ECONOMIA DE BATERIA',
          badgeColor: 'bg-slate-100 text-slate-800 border-slate-300',
          icon: '🔌',
          description: 'Coloca o rastreador em modo de repouso ou suspende a atualização contínua.',
          howItWorks: 'Economiza a bateria interna e a bateria do veículo. Pode ser despertado ao ligar o veículo ou enviar novo comando.',
          confirmLabel: 'Confirmar Modo Standby',
          confirmColor: 'bg-slate-700 hover:bg-slate-800 text-white',
          onConfirm: () => executeAction('shutdown', vehicle),
          vehicle
        });
        break;
    }
  };
  const vehiclesRef = useRef(vehicles);

  // Auto-select first vehicle on startup so map focuses immediately (disabled to show all cars on screen on startup)
  // useEffect(() => {
  //   if (vehicles && vehicles.length > 0 && !selectedVehicle) {
  //     setSelectedVehicle(vehicles[0]);
  //   }
  // }, [vehicles, selectedVehicle]);

  // Request browser/native notification permissions and create high-priority channels on load
  useEffect(() => {
    const checkNotificationPermission = async () => {
      if (Capacitor.isNativePlatform()) {
        try {
          // Register High-Importance notification channel for Heads-Up / Alarm sounds
          try {
            await LocalNotifications.createChannel({
              id: 'high_priority_alerts',
              name: 'Alertas de Urgência',
              description: 'Notificações de alta prioridade para o rastreador',
              importance: 5,
              visibility: 1,
              vibration: true,
              sound: 'default'
            });
          } catch (channelErr) {
            console.warn('Channel creation warning:', channelErr);
          }

          const status = await LocalNotifications.checkPermissions();
          setNotificationPermissionStatus(status.display);
        } catch (e) {
          console.warn('Error checking native notifications:', e);
        }
      } else if (typeof window !== 'undefined' && 'Notification' in window) {
        if (Notification.permission === 'default') {
          Notification.requestPermission().then(permission => {
            setNotificationPermissionStatus(permission);
            if (permission === 'granted') {
              showToast('🔔 Permissão de notificações concedida com sucesso!');
            }
          });
        } else {
          setNotificationPermissionStatus(Notification.permission);
        }
      }
    };
    
    checkNotificationPermission();
  }, []);

  const requestBatteryOptimizationExemption = async () => {
    if (Capacitor.isNativePlatform()) {
      try {
        showToast('⚡ Abrindo exceção de Otimização de Bateria... Marque "Sem Restrições" para garantir notificações com o app fechado.');
        try {
          window.open('android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', '_system');
        } catch (e) {
          window.open('android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS', '_system');
        }
      } catch (e) {
        showToast('⚡ No Android: Vá em Configurações > Apps > Rastreador > Bateria > Sem Restrições.');
      }
    } else {
      showToast('⚡ Ative a execução em segundo plano para o aplicativo nas configurações do navegador.');
    }
  };

  const requestNotificationPermission = async () => {
    if (Capacitor.isNativePlatform()) {
      try {
        const result = await LocalNotifications.requestPermissions();
        setNotificationPermissionStatus(result.display);
        if (result.display === 'granted') {
          showToast('🔔 Notificações nativas e alarmes exatos ativados com sucesso!');
          // Solcita exceção de otimização de bateria para evitar cancelamento pelo Android em modo de espera
          requestBatteryOptimizationExemption();
        } else {
          showToast('⚠️ Permissão de notificações negada pelo sistema.');
        }
      } catch (e) {
        console.warn('Native notification request error:', e);
        showToast('❌ Erro ao solicitar notificações nativas.');
      }
      return;
    }

    const getNotificationIconUrl = () => {
      try {
        return new URL('./icon-192.png', window.location.href).href;
      } catch (e) {
        return '/icon-192.png';
      }
    };

    if (typeof window !== 'undefined' && 'Notification' in window) {
      try {
        const permission = await Notification.requestPermission();
        setNotificationPermissionStatus(permission);
        if (permission === 'granted') {
          showToast('🔔 Notificações ativadas no navegador!');
          try {
            new Notification('GKD Mobility', {
              body: 'Notificações em tempo real ativadas com sucesso!',
              icon: getNotificationIconUrl()
            });
          } catch (e) {}
        } else if (permission === 'denied') {
          showToast('⚠️ Permissão de notificações foi bloqueada no navegador.');
        }
      } catch (e) {
        console.warn('Notification permission error:', e);
      }
    } else {
      showToast('⚠️ Seu navegador não suporta notificações nativas.');
    }
  };

  // Notifications State - permanently clean when deleted
  const [notifications, setNotifications] = useState<AppNotification[]>(() => {
    try {
      const wasCleared = localStorage.getItem('app_notifications_cleared');
      if (wasCleared === 'true') {
        return [];
      }
      const saved = localStorage.getItem('app_notifications');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {}
    return [];
  });
  const [showNotificationDrawer, setShowNotificationDrawer] = useState(false);
  const [notificationFilter, setNotificationFilter] = useState<'all' | 'unread' | 'critical'>('all');
  const [showLegendModal, setShowLegendModal] = useState(false);

  const [voiceAlertsEnabled, setVoiceAlertsEnabled] = useState<boolean>(() => {
    return localStorage.getItem('fleet_voice_alerts') !== 'false';
  });

  const toggleVoiceAlerts = () => {
    const next = !voiceAlertsEnabled;
    setVoiceAlertsEnabled(next);
    localStorage.setItem('fleet_voice_alerts', String(next));
    if (next && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const utter = new SpeechSynthesisUtterance('Alertas por voz ativados.');
      utter.lang = 'pt-BR';
      window.speechSynthesis.speak(utter);
    } else if (!next && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  };

  const speakAlert = (text: string) => {
    try {
      if (voiceAlertsEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = 'pt-BR';
        utterance.rate = 1.05;
        utterance.pitch = 1.0;
        window.speechSynthesis.speak(utterance);
      }
    } catch (e) {
      console.error('Speech synthesis error:', e);
    }
  };

  // Gerenciamento permanente do botão voltar nativo do Android (@capacitor/app)
  // Nunca fecha o app: se estiver em qualquer tela ou modal que não seja a inicial, volta para a tela inicial ('rastreamento').
  // Se já estiver na tela inicial, não faz nada.
  useEffect(() => {
    let isCancelled = false;
    let backListenerHandle: any = null;

    CapApp.addListener('backButton', () => {
      // 1. Se houver gavetas ou modais abertos, fecha-os para retornar à visualização inicial
      if (sidebarOpen) {
        setSidebarOpen(false);
        return;
      }
      if (showNotificationDrawer) {
        setShowNotificationDrawer(false);
        return;
      }
      if (editingVehicle || modalMode) {
        setEditingVehicle(null);
        setModalMode(null);
        return;
      }
      if (showVersionModal) {
        setShowVersionModal(false);
        return;
      }
      if (showBatteryOptimizationModal) {
        setShowBatteryOptimizationModal(false);
        return;
      }
      if (photoViewerUrl) {
        setPhotoViewerUrl(null);
        return;
      }
      if (isRouteManagerOpen) {
        setIsRouteManagerOpen(false);
        return;
      }
      if (activeRoute) {
        setActiveRoute(null);
        return;
      }

      // 2. Se estiver em qualquer tela/módulo diferente do inicial ('rastreamento'), volta para a tela inicial
      if (activeModule !== 'rastreamento') {
        setActiveModule('rastreamento');
        return;
      }

      // 3. Se já estiver na tela inicial ('rastreamento'), não faz nada (nunca fecha o app)
    }).then(handle => {
      if (isCancelled) {
        handle.remove();
      } else {
        backListenerHandle = handle;
      }
    }).catch(err => {
      console.warn('Erro ao configurar listener do botão voltar do CapApp:', err);
    });

    return () => {
      isCancelled = true;
      if (backListenerHandle && typeof backListenerHandle.remove === 'function') {
        backListenerHandle.remove();
      }
    };
  }, [
    sidebarOpen,
    showNotificationDrawer,
    editingVehicle,
    modalMode,
    showVersionModal,
    showBatteryOptimizationModal,
    photoViewerUrl,
    isRouteManagerOpen,
    activeRoute,
    activeModule,
    setActiveModule,
    setSidebarOpen,
    setEditingVehicle
  ]);

  useEffect(() => {
    const unsubscribe = safeOnSnapshot(collection(db, 'notifications'), (snapshot) => {
      const list: AppNotification[] = snapshot.docs.map((docSnap: any) => ({
        id: docSnap.id,
        ...docSnap.data()
      } as AppNotification));
      
      setNotifications(list.sort((a, b) => b.id.localeCompare(a.id)));
      try {
        localStorage.setItem('app_notifications', JSON.stringify(list));
        if (list.length === 0) {
          localStorage.setItem('app_notifications_cleared', 'true');
        } else {
          localStorage.setItem('app_notifications_cleared', 'false');
        }
      } catch (e) {}
    }, (error) => {
      console.warn('Notifications snapshot warning:', error);
    });
    
    const unsubscribeGeofences = safeOnSnapshot(collection(db, 'geofences'), (snapshot) => {
      const list: Geofence[] = snapshot.docs.map((docSnap: any) => ({
        id: docSnap.id,
        ...docSnap.data()
      } as Geofence));
      setGeofences(list);
    });

    return () => {
      unsubscribe();
      unsubscribeGeofences();
    };
  }, []);

  const addNotification = (
    notif: Omit<AppNotification, 'id' | 'timestamp' | 'read'>,
    scheduledDate?: Date
  ) => {
    const targetDate = scheduledDate || new Date(Date.now() + 100);
    const newNotif: AppNotification = {
      ...notif,
      id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: targetDate.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
      read: false
    };

    // Play subtle audio alert chime (only if immediate)
    try {
      if (typeof window !== 'undefined' && (!scheduledDate || scheduledDate.getTime() <= Date.now() + 1000)) {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = notif.severity === 'critical' ? 'sawtooth' : 'sine';
          osc.frequency.setValueAtTime(notif.severity === 'critical' ? 880 : 587.33, ctx.currentTime);
          osc.frequency.exponentialRampToValueAtTime(notif.severity === 'critical' ? 440 : 880, ctx.currentTime + 0.25);
          gain.gain.setValueAtTime(0.12, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.25);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start();
          osc.stop(ctx.currentTime + 0.26);
        }
      }
    } catch (e) {}

    // 1. In-app visual toast (Mobile UI replica) - only show toast immediately if not a future scheduled alarm
    if (!scheduledDate || scheduledDate.getTime() <= Date.now() + 1000) {
      showToast(notif.message);
      speakAlert(`${notif.title}. ${notif.message}`);
    }

    // 2. Real Native Local Notification (Capacitor for Android/iOS)
    // Scheduled using Android native AlarmManager exact trigger with schedule: { at: targetDate, allowWhileIdle: true }
    // Uses SCHEDULE_EXACT_ALARM / USE_EXACT_ALARM - Controlled by Android OS to fire even with app closed
    if (Capacitor.isNativePlatform()) {
      LocalNotifications.schedule({
        notifications: [
          {
            title: newNotif.title,
            body: newNotif.message,
            id: Math.floor(Math.random() * 10000000),
            channelId: 'high_priority_alerts',
            schedule: { 
              at: targetDate, 
              allowWhileIdle: true 
            },
            sound: 'default',
            smallIcon: 'ic_stat_icon', // Small icon generated by build script
            largeIcon: 'ic_large_icon', // Full-color app icon on Android
            iconColor: '#2563EB',
            actionTypeId: '',
            extra: {
              notifId: newNotif.id,
              vehicleId: newNotif.vehicleId
            }
          }
        ]
      }).catch(err => console.warn('Native Local Notification error:', err));
    } 
    // 3. Real Browser Native Notification (Desktop fallback)
    else if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        let iconUrl = '/icon-192.png';
        try {
          iconUrl = new URL('./icon-192.png', window.location.href).href;
        } catch (e) {}

        const delay = Math.max(0, targetDate.getTime() - Date.now());
        if (delay <= 1000) {
          new Notification(newNotif.title, {
            body: newNotif.message,
            icon: iconUrl,
            badge: iconUrl
          });
        } else {
          setTimeout(() => {
            new Notification(newNotif.title, {
              body: newNotif.message,
              icon: iconUrl,
              badge: iconUrl
            });
          }, delay);
        }
      } catch (e) {
        console.warn('Browser Native notification error:', e);
      }
    }

    // Save to Firestore cloud
    safeSetDoc(doc(db, 'notifications', newNotif.id), cleanFirestoreData(newNotif)).catch(err => {
      console.warn('Error saving notification to cloud:', err);
    });

    setNotifications(prev => {
      const updated = [newNotif, ...prev.filter(n => n.id !== newNotif.id)];
      try {
        localStorage.setItem('app_notifications', JSON.stringify(updated.slice(0, 50)));
        localStorage.setItem('app_notifications_cleared', 'false');
      } catch (e) {}
      return updated;
    });
  };

  const markAllNotificationsAsRead = () => {
    notifications.forEach(n => {
      if (!n.read) {
        safeSetDoc(doc(db, 'notifications', n.id), { ...n, read: true }, { merge: true }).catch(err => {});
      }
    });

    setNotifications(prev => {
      const updated = prev.map(n => ({ ...n, read: true }));
      try { localStorage.setItem('app_notifications', JSON.stringify(updated)); } catch(e) {}
      return updated;
    });
  };

  const handleDeleteNotification = async (notifId: string) => {
    try {
      await safeDeleteDoc(doc(db, 'notifications', notifId));
    } catch (e) {
      console.warn('Error deleting notification from firestore:', e);
    }
    setNotifications(prev => {
      const updated = prev.filter(n => n.id !== notifId);
      try {
        localStorage.setItem('app_notifications', JSON.stringify(updated));
        if (updated.length === 0) {
          localStorage.setItem('app_notifications_cleared', 'true');
        }
      } catch (e) {}
      return updated;
    });
  };

  const clearNotifications = () => {
    notifications.forEach(n => {
      safeDeleteDoc(doc(db, 'notifications', n.id)).catch(err => {});
    });
    setNotifications([]);
    try {
      localStorage.setItem('app_notifications', JSON.stringify([]));
      localStorage.setItem('app_notifications_cleared', 'true');
    } catch (e) {}
    showToast('🗑️ Todas as notificações foram apagadas permanentemente.');
  };

  const handleFileUploadAndCompress = (file: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (uploadEvent) => {
      const rawData = uploadEvent.target?.result as string;
      if (!rawData) return;
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_SIZE = 300;
        let width = img.width;
        let height = img.height;
        if (width > height) {
          if (width > MAX_SIZE) {
            height = Math.round((height * MAX_SIZE) / width);
            width = MAX_SIZE;
          }
        } else {
          if (height > MAX_SIZE) {
            width = Math.round((width * MAX_SIZE) / height);
            height = MAX_SIZE;
          }
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
          const compressedDataUrl = canvas.toDataURL('image/jpeg', 0.82);
          setEditingVehicle((prev: any) => prev ? ({ ...prev, photoUrl: compressedDataUrl }) : null);
          showToast('📸 Foto otimizada e anexada com sucesso!');
        } else {
          setEditingVehicle((prev: any) => prev ? ({ ...prev, photoUrl: rawData }) : null);
        }
      };
      img.src = rawData;
    };
    reader.readAsDataURL(file);
  };

  const handleListItemClick = (v: Vehicle) => {
    handleSelectAndLocateVehicle(v);
    setActiveModule('rastreamento');
    setSidebarOpen(false);
  };

  const handleSelectAndLocateVehicle = (v: Vehicle) => {
    setSelectedVehicle(v);
    setSelectedVehicleIds([v.id]);
  };

  useEffect(() => {
    if (isRecording && vehicles.length > 0) {
      const activeVehicle = selectedVehicle || vehicles[0];
      if (activeVehicle) {
        setRecordingPoints(prev => {
          const last = prev[prev.length - 1];
          if (!last || last.lat !== activeVehicle.lat || last.lng !== activeVehicle.lng) {
            return [
              ...prev,
              {
                lat: activeVehicle.lat,
                lng: activeVehicle.lng,
                speed: activeVehicle.speed || 35,
                timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
              }
            ];
          }
          return prev;
        });
      }
    }
  }, [vehicles, isRecording, selectedVehicle]);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval>;
    if (isPlayingPlayback && activeRoute && activeRoute.points && activeRoute.points.length > 0) {
      interval = setInterval(() => {
        setPlaybackIndex(prev => {
          if (prev === null) return 0;
          if (prev >= activeRoute.points.length - 1) {
            setIsPlayingPlayback(false);
            return prev;
          }
          return prev + 1;
        });
      }, 800);
    }
    return () => clearInterval(interval);
  }, [isPlayingPlayback, activeRoute]);

  const handleStartPlayback = (route: SavedRoute) => {
    setActiveRoute(route);
    setPlaybackIndex(0);
    setIsPlayingPlayback(true);
  };

  const handleStopPlayback = () => {
    setIsPlayingPlayback(false);
    setPlaybackIndex(null);
  };

  useEffect(() => {
    vehiclesRef.current = vehicles;
    if (selectedVehicle) {
      const current = vehicles.find(v => v.id === selectedVehicle.id);
      if (current) {
        setSelectedVehicle(current);
      } else {
        setSelectedVehicle(null);
      }
    }
    if (selectedVehicleIds.length > 0) {
      const validIds = selectedVehicleIds.filter(id => vehicles.some(v => v.id === id));
      if (validIds.length !== selectedVehicleIds.length) {
        setSelectedVehicleIds(validIds);
      }
    }
  }, [vehicles]);

  // Sync open editingVehicle with live vehicles updates
  useEffect(() => {
    if (editingVehicle && editingVehicle.id) {
      const live = vehicles.find(v => v.id === editingVehicle.id);
      if (live && (
        live.lat !== editingVehicle.lat || 
        live.lng !== editingVehicle.lng || 
        live.status !== editingVehicle.status || 
        live.speed !== editingVehicle.speed ||
        (modalMode !== 'details' && (
          live.totalMileage !== editingVehicle.totalMileage ||
          live.dailyMileage !== editingVehicle.dailyMileage
        )) ||
        Boolean(live.settings?.isBlocked) !== Boolean(editingVehicle.settings?.isBlocked) ||
        Boolean(live.settings?.pendingBlock) !== Boolean(editingVehicle.settings?.pendingBlock)
      )) {
        setEditingVehicle(prev => prev ? {
          ...prev,
          lat: live.lat,
          lng: live.lng,
          speed: live.speed,
          status: live.status,
          ...(modalMode !== 'details' ? {
            totalMileage: live.totalMileage,
            dailyMileage: live.dailyMileage
          } : {}),
          settings: {
            ...live.settings,
            ...prev.settings,
            isBlocked: Boolean(live.settings?.isBlocked),
            pendingBlock: Boolean(live.settings?.pendingBlock)
          }
        } : null);
      }
    }
  }, [vehicles, modalMode]);

  // Motor de Alertas de Cerca Virtual
  useEffect(() => {
    if (!vehicles || !geofences || vehicles.length === 0 || geofences.length === 0) return;
    
    vehicles.forEach(v => {
      if (!v.lat || !v.lng) return;
      
      const currentlyInside = geofences.filter(g => {
        const distanceMeters = calculateDistanceKm(v.lat, v.lng, g.lat, g.lng) * 1000;
        return distanceMeters <= g.radius;
      }).map(g => g.id);
      
      const previouslyInside = v.insideGeofences || [];
      const entered = currentlyInside.filter(id => !previouslyInside.includes(id));
      const exited = previouslyInside.filter(id => !currentlyInside.includes(id));
      
      if (entered.length > 0 || exited.length > 0) {
        // Usa setTimeout para evitar warnings de renderização enquanto o useEffect está ativo
        setTimeout(() => {
          const updatedVehicle = { ...v, insideGeofences: currentlyInside };
          if (handleUpdateVehicle) handleUpdateVehicle(updatedVehicle);
          
          entered.forEach(gId => {
            const g = geofences.find(geo => geo.id === gId);
            if (g && isAlarmAllowed(v, 'cerca', v.settings?.geofenceNotify !== false)) addNotification({ title: 'Entrada de Cerca', message: `${v.name || 'Veículo'} ENTROU na cerca virtual "${g.name}".`, type: 'geofence', severity: 'info', vehicleName: v.name, vehicleId: v.id, lat: v.lat, lng: v.lng });
          });
          exited.forEach(gId => {
            const g = geofences.find(geo => geo.id === gId);
            if (g && isAlarmAllowed(v, 'cerca', v.settings?.geofenceNotify !== false)) addNotification({ title: 'Saída de Cerca', message: `${v.name || 'Veículo'} SAIU da cerca virtual "${g.name}".`, type: 'geofence', severity: 'warning', vehicleName: v.name, vehicleId: v.id, lat: v.lat, lng: v.lng });
          });
        }, 0);
      }
    });
  }, [vehicles, geofences]);

  const prevRawIgnitionRef = useRef<Record<string, boolean>>({});
  const lastBlockedAlertRef = useRef<Record<string, { eventTs: number; wallMs: number }>>((() => {
    try {
      const raw = localStorage.getItem('gkd_blocked_start_alerts_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {}
    return {};
  })());
  const lastBlockedMsgScanWallMsRef = useRef<number>(0);

  // Real-time Flespi telemetry polling (runs every 3 seconds when link access is allowed)
  useEffect(() => {
    if (isPublicView && linkAccessState !== 'allowed') {
      return;
    }

    const triggerBlockedStartNotification = (
      v: Vehicle,
      lat: number,
      lng: number,
      eventTsSec: number
    ) => {
      if (isPublicView) return;
      const nowMs = Date.now();
      const prev = lastBlockedAlertRef.current[v.id] || { eventTs: 0, wallMs: 0 };
      if (eventTsSec > 0 && eventTsSec <= prev.eventTs) return;
      if (nowMs - prev.wallMs < 5000) return;

      const updatedEntry = {
        eventTs: Math.max(prev.eventTs, eventTsSec || Math.floor(nowMs / 1000)),
        wallMs: nowMs
      };
      lastBlockedAlertRef.current[v.id] = updatedEntry;
      try {
        localStorage.setItem('gkd_blocked_start_alerts_v1', JSON.stringify(lastBlockedAlertRef.current));
      } catch {}

      addNotification({
        title: '🚨 TENTATIVA DE PARTIDA COM CARRO BLOQUEADO!',
        message: `ALERTA DE SEGURANÇA: O motorista tentou dar partida / ligar a ignição de ${v.name}, mas o veículo encontra-se BLOQUEADO!`,
        type: 'system',
        severity: 'critical',
        vehicleId: v.id,
        vehicleName: v.name,
        lat: lat || v.lat,
        lng: lng || v.lng
      });
    };

    const fetchRealTimeFlespi = async () => {
      if (!Capacitor.isNativePlatform()) return;
      if (isPublicView && linkAccessRef.current !== 'allowed') return;
      try {
        const response = await fetch(`https://flespi.io/gw/devices/all/telemetry/position.latitude,position.longitude,position.speed,position.direction,position.satellites,position.hdop,vehicle.mileage,can.vehicle.mileage,can.odometer,position.mileage,total.mileage,engine.ignition.status,ignition.status,vehicle.ignition.status,can.engine.ignition.status,engine.ignition.on,io.ignition,input.ignition,io.acc,acc.status,din.1,din.2,acc,input.1,input.2,io.1,io.2,ignition,engine.status,ident,timestamp,server.timestamp,battery.level,battery.voltage,external.powersource.voltage,power.voltage,external.powersource.status,alarm.code,event.code,alarm.acc.status,alarm.type`, {
          headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` }
        });
        const data = await response.json();
        
        if (data && data.errors) {
          const errReason = data.errors[0]?.reason || '';
          if (errReason.includes('limit of REST traffic') || data.errors[0]?.code === 5) {
            return;
          }
          console.error("Flespi API Error:", data.errors);
          setFlespiError(`Falha de Conexão Flespi: ${errReason || 'Erro desconhecido'}`);
          return;
        } else if (flespiError) {
          setFlespiError(null);
        }

        if (data && data.result && Array.isArray(data.result)) {
          const currentVehicles = vehiclesRef.current;
          let anyChanged = false;

          const nextVehicles = currentVehicles.map(v => {
            if (!v.trackerNumber) return v;
            
            const trackerClean = String(v.trackerNumber || '').trim();
            const device = data.result.find((d: any) => {
              const devIdent = String(d.telemetry?.ident?.value || '').trim();
              const devId = String(d.id || '').trim();
              return (devIdent && devIdent === trackerClean) || (devId && devId === trackerClean);
            });
            if (!device || !device.telemetry) return v;

            const t = device.telemetry;
            console.log(`[DEBUG] Telemetry for ${v.name}:`, t);
            const realLat = t['position.latitude']?.value ?? v.lat;
            const realLng = t['position.longitude']?.value ?? v.lng;
            const rawSpeed = Number(t['position.speed']?.value || 0);
            const speedTs = t['position.speed']?.ts ?? 0;
            const nowSec = Date.now() / 1000;
            const isStaleSpeed = speedTs > 0 && (nowSec - speedTs > 180);

            const ignitionParam =
              t['engine.ignition.status'] ??
              t['ignition.status'] ??
              t['vehicle.ignition.status'] ??
              t['can.engine.ignition.status'] ??
              t['engine.ignition.on'] ??
              t['io.ignition'] ??
              t['input.ignition'] ??
              t['io.acc'] ??
              t['acc.status'] ??
              t['acc'] ??
              t['din.1'] ??
              t['din.2'] ??
              t['input.1'] ??
              t['input.2'] ??
              t['io.1'] ??
              t['io.2'] ??
              t['ignition'] ??
              t['engine.status'];
            const explicitIgnition = ignitionParam?.value;
            const ignitionTs = Number(ignitionParam?.ts || 0);

            // Precision & Anti-Drift:
            // 1. If ignition is explicitly false (motor desligado), speed is strictly 0.
            // 2. If speed timestamp is stale (> 3 minutes without update), speed is 0.
            // 3. If speed is under 4 km/h (GPS drift/jitter while stopped), speed is 0.
            let realSpeed = Math.round(rawSpeed);
            if (explicitIgnition === false || isStaleSpeed || realSpeed < 4) {
              realSpeed = 0;
            }

            const ignition = explicitIgnition !== undefined ? Boolean(explicitIgnition) : (realSpeed >= 4 || (!v.settings?.isBlocked && (v.status === 'IgnitionOn' || v.status === 'Moving')));
            
            // --- BLOQUEIO SEGURO (SAFE BLOCK) LOGIC ---
            // Se houver um bloqueio pendente e a ignição acabou de ser desligada
            if (v.settings?.pendingBlock && !ignition) {
              console.log(`[Safe Block] Ignition turned OFF for ${v.name}. Executing pending block command...`);
              try {
                const baseline = { eventTs: Math.floor(Date.now() / 1000), wallMs: Date.now() };
                lastBlockedAlertRef.current[v.id] = baseline;
                localStorage.setItem('gkd_blocked_start_alerts_v1', JSON.stringify(lastBlockedAlertRef.current));
              } catch {}
              prevRawIgnitionRef.current[v.id] = false;
              
              // Atualiza localmente e sincroniza com Firestore imediatamente antes de enviar
              const updatedSettings = {
                ...v.settings,
                pendingBlock: false,
                isBlocked: true
              };
              const finalV = { ...v, settings: updatedSettings, status: 'Stopped' as const };
              handleUpdateVehicle(finalV);
              
              try {
                if (v.id && v.id !== 'new') {
                  safeUpdateDoc(doc(db, 'cars', v.id), {
                    'settings.pendingBlock': false,
                    'settings.isBlocked': true
                  }).catch(() => {});
                }
              } catch (e) {}

              // Envia o comando via Flespi com compatibilidade ampliada
              sendFlespiCommand(v.trackerNumber || v.name, `stop${v.settings?.smsPassword || '123456'}`, v.name);
              
              // Notificação de execução bem sucedida
              addNotification({
                title: '🔒 Bloqueio Seguro Executado',
                message: `O veículo ${v.name} desligou a ignição e o bloqueio automático foi ativado com sucesso.`,
                type: 'command',
                severity: 'critical',
                vehicleId: v.id,
                vehicleName: v.name,
                lat: realLat,
                lng: realLng
              });
              
              anyChanged = true;
              return finalV;
            }

            // Power cut detection (12V disconnected / cable cut) - only consider fresh telemetry within 300s
            const extVoltVal = t['external.powersource.voltage']?.value ?? t['power.voltage']?.value;
            const extVoltTs = t['external.powersource.voltage']?.ts ?? t['power.voltage']?.ts ?? 0;
            const extStatusVal = t['external.powersource.status']?.value;
            const extStatusTs = t['external.powersource.status']?.ts ?? 0;
            const alarmStr = String(t['alarm.code']?.value || t['event.code']?.value || '').toLowerCase();
            const alarmTs = t['alarm.code']?.ts ?? t['event.code']?.ts ?? 0;
            const powerOffAlarmVal = t['power.off.alarm']?.value;
            const powerOffAlarmTs = t['power.off.alarm']?.ts ?? 0;

            const isRecentAlarm = (nowSec - alarmTs < 300 && (alarmStr.includes('power_cut') || alarmStr.includes('power.cut') || alarmStr.includes('cut_power') || alarmStr.includes('powercut'))) ||
                                  (nowSec - powerOffAlarmTs < 300 && powerOffAlarmVal === true);
            const isRecentPowerStatusCut = (nowSec - extStatusTs < 300 && extStatusVal === false);
            const isRecentExtDrop = (nowSec - extVoltTs < 300 && typeof extVoltVal === 'number' && extVoltVal > 0.5 && extVoltVal < 5.0);

            const isPowerCut = isRecentAlarm || isRecentPowerStatusCut || isRecentExtDrop;
            
            if (isPowerCut) {
              console.log(`[Debug] Power Cut detected for ${v.name}: Alarm=${isRecentAlarm}, StatusCut=${isRecentPowerStatusCut}, VoltDrop=${isRecentExtDrop}, Volt=${extVoltVal}, AlarmStr=${alarmStr}`);
            }
            
            // Find latest timestamp among parameters to check if online
            const timestamps = [
              t['position.latitude']?.ts,
              t['server.timestamp']?.ts,
              t['timestamp']?.ts,
              t['ident']?.ts,
              t['engine.ignition.status']?.ts,
              t['ignition.status']?.ts,
              t['external.powersource.voltage']?.ts
            ].filter(Boolean) as number[];
            const latestTs = timestamps.length > 0 ? Math.max(...timestamps) : (v.lastTelemetryTime || 0);
            
            // If ignition is OFF, tracker sleeps and pings periodically. Allow 24 hours or if device is connected.
            const isOnline = latestTs > 0 && (Boolean(device.connected) || (((Date.now() / 1000) - latestTs) < (ignition ? 3600 : 86400)));
            
            let newStatus: Vehicle['status'] = v.status || 'IgnitionOff';
            if (v.settings?.isBlocked) {
              newStatus = 'Stopped';
            } else if (isPowerCut) {
              newStatus = 'NoBattery';
            } else if (!isOnline) {
              newStatus = 'Offline';
            } else if (explicitIgnition === false) {
              newStatus = 'IgnitionOff';
            } else if (ignition && realSpeed >= 4) {
              newStatus = 'Moving';
            } else {
              newStatus = ignition ? 'IgnitionOn' : 'IgnitionOff';
            }

            // Check day change to reset dailyMileage automatically
            const todayDateStr = getLocalTodayKey();
            let currentDailyMileage = typeof v.dailyMileage === 'number' ? v.dailyMileage : (Number(v.dailyMileage) || 0);
            const newSettings = v.settings ? { ...v.settings } : {} as any;
            if (newSettings.lastMileageDate && newSettings.lastMileageDate !== todayDateStr) {
              currentDailyMileage = 0;
            }
            newSettings.lastMileageDate = todayDateStr;

            // Check Flespi direct CAN/tracker mileage if hardware sends it
            const flespiMileageRaw =
              t['vehicle.mileage']?.value ??
              t['can.vehicle.mileage']?.value ??
              t['can.odometer']?.value ??
              t['position.mileage']?.value ??
              t['total.mileage']?.value;
            let flespiMileageKm: number | null = null;
            if (typeof flespiMileageRaw === 'number' && flespiMileageRaw > 0) {
              flespiMileageKm = flespiMileageRaw > 500000 ? flespiMileageRaw / 1000 : flespiMileageRaw;
            }

            // Compute raw coordinate displacement unconditionally so exact GPS position is always tracked
            const hasValidRealCoords = typeof realLat === 'number' && typeof realLng === 'number' && !isNaN(realLat) && !isNaN(realLng) && realLat !== 0 && realLng !== 0;
            const rawPositionDeltaKm = (hasValidRealCoords && v.lat && v.lng)
              ? calculateDistanceKm(v.lat, v.lng, realLat, realLng)
              : 0;

            // Compute real distance increment from GPS coordinates (filters parked drift < 8m & impossible jumps)
            let deltaKm = 0;
            if (hasValidRealCoords && v.lat && v.lng && v.lastTelemetryTime && (v.lat !== realLat || v.lng !== realLng)) {
              const dtSec = Math.max(1, latestTs - (v.lastTelemetryTime || latestTs));
              const impliedSpeedKmh = (rawPositionDeltaKm / dtSec) * 3600;
              if (
                rawPositionDeltaKm >= 0.008 &&
                rawPositionDeltaKm <= 15 &&
                impliedSpeedKmh <= 220 &&
                (realSpeed >= 1 || newStatus === 'Moving' || newStatus === 'IgnitionOn' || ignition || impliedSpeedKmh >= 6)
              ) {
                deltaKm = rawPositionDeltaKm;
              }
            }

            const currentTotalMileage = typeof v.totalMileage === 'number' ? v.totalMileage : (Number(v.totalMileage) || 0);

            // Use hardware CAN/tracker mileage when reported (unless user manually calibrated a dashboard cluster offset)
            const newTotalMileage = (flespiMileageKm !== null && !newSettings.odometerCalibrated)
              ? Number(flespiMileageKm.toFixed(1))
              : Number((currentTotalMileage + deltaKm).toFixed(2));

            const newDailyMileage = Number((currentDailyMileage + deltaKm).toFixed(2));

            // Keep initialMileageMeters aligned when moving
            if (deltaKm > 0 && typeof newSettings.initialMileageMeters === 'number') {
              newSettings.initialMileageMeters += (deltaKm * 1000);
            }

            const realSatellites = t['position.satellites']?.value ?? (v.satellites || 12);
            const realHdop = t['position.hdop']?.value ?? (v.hdop || 0.9);
            
            let batteryLevel = t['battery.level']?.value;
            const internalVoltage = t['battery.voltage']?.value;
            const extVoltage = t['external.powersource.voltage']?.value ?? t['power.voltage']?.value;
            if (batteryLevel === undefined && internalVoltage !== undefined) {
              let pct = ((internalVoltage - 3.6) / (4.2 - 3.6)) * 100;
              batteryLevel = Math.max(0, Math.min(100, pct));
            }
            const externalVoltage = extVoltage;
            
            // Checar corte de bateria e bateria baixa
            if (isPowerCut) {
              newStatus = 'NoBattery';
              if (!v.powerCut && (v.externalVoltage === undefined || v.externalVoltage >= 5)) {
                // Corte de energia detectado (transição)
                if (isAlarmAllowed(v, 'bateria', v.settings?.powerNotify !== false)) {
                  addNotification({
                    title: '🚨 Corte de Energia / Bateria Desconectada',
                    message: `O rastreador de ${v.name} perdeu a alimentação principal de 12V! Bateria do veículo foi removida ou cortada. Operando na bateria interna de emergência.`,
                    type: 'battery',
                    severity: 'critical',
                    vehicleId: v.id,
                    vehicleName: v.name,
                    lat: realLat,
                    lng: realLng
                  });
                }
              }
            }
            if (batteryLevel !== undefined && batteryLevel <= 20 && (v.batteryLevel === undefined || v.batteryLevel > 20)) {
              // Bateria fraca backup
              if (isAlarmAllowed(v, 'bateria', v.settings?.batteryNotify !== false)) {
                addNotification({
                  title: '🔋 Bateria de Backup Fraca',
                  message: `O rastreador de ${v.name} está rodando na bateria de backup e restam apenas ${Math.round(batteryLevel)}%.`,
                  type: 'battery',
                  severity: 'warning',
                  vehicleId: v.id,
                  vehicleName: v.name,
                  lat: realLat,
                  lng: realLng
                });
              }
            }

            // --- ALERTA CRÍTICO: TENTATIVA DE PARTIDA COM CARRO BLOQUEADO ---
            // Independente de status visual ('Stopped') e independente de filtro accNotify
            const isBlocked = Boolean(v.settings?.isBlocked);
            const hadPrevRawIgnition = Object.prototype.hasOwnProperty.call(prevRawIgnitionRef.current, v.id);
            const prevRawIgnition = prevRawIgnitionRef.current[v.id];
            prevRawIgnitionRef.current[v.id] = ignition;

            if (isBlocked && !isPublicView) {
              const lastAlertInfo = lastBlockedAlertRef.current[v.id] || { eventTs: 0, wallMs: 0 };
              const accAlarmVal = Boolean(t['alarm.acc.status']?.value);
              const accAlarmTs = Number(t['alarm.acc.status']?.ts || 0);
              const alarmTypeStr = String(t['alarm.type']?.value || '').toLowerCase();
              const combinedAlarmStr = `${alarmStr} ${alarmTypeStr}`;

              const hasAccOrStartAlarm =
                (accAlarmVal && accAlarmTs > 0 && (nowSec - accAlarmTs) < 180 && accAlarmTs > lastAlertInfo.eventTs) ||
                (alarmTs > 0 && (nowSec - alarmTs) < 180 && alarmTs > lastAlertInfo.eventTs && /acc|ignition|illegal|start|engine/.test(combinedAlarmStr));

              const turnedKeyOn = hadPrevRawIgnition
                ? (!prevRawIgnition && ignition)
                : (ignition && ignitionTs > 0 && (nowSec - ignitionTs) < 180 && ignitionTs > lastAlertInfo.eventTs);

              const freshIgnitionEvent =
                ignition &&
                ignitionTs > 0 &&
                (nowSec - ignitionTs) < 120 &&
                ignitionTs > lastAlertInfo.eventTs &&
                !prevRawIgnition;

              if (turnedKeyOn || freshIgnitionEvent || hasAccOrStartAlarm) {
                const eventTs = Math.max(ignitionTs || 0, accAlarmTs || 0, alarmTs || 0, Math.floor(nowSec));
                triggerBlockedStartNotification(v, realLat, realLng, eventTs);
              }
            }

            // Alertas em tempo real de Ignição (veículos não bloqueados)
            if (!isBlocked && v.status && v.status !== newStatus) {
              if ((v.status === 'IgnitionOff' || v.status === 'Offline') && (newStatus === 'IgnitionOn' || newStatus === 'Moving')) {
                if (isAlarmAllowed(v, 'acc', v.settings?.accNotify !== false)) {
                  addNotification({
                    title: '🔑 Ignição Ligada',
                    message: `O veículo ${v.name} deu partida / ligou a ignição.`,
                    type: 'command',
                    severity: 'info',
                    vehicleId: v.id,
                    vehicleName: v.name,
                    lat: realLat,
                    lng: realLng
                  });
                }
              } else if ((v.status === 'IgnitionOn' || v.status === 'Moving') && newStatus === 'IgnitionOff') {
                if (isAlarmAllowed(v, 'acc', v.settings?.accNotify !== false)) {
                  addNotification({
                    title: '🅿️ Ignição Desligada',
                    message: `O veículo ${v.name} desligou o motor e estacionou.`,
                    type: 'command',
                    severity: 'info',
                    vehicleId: v.id,
                    vehicleName: v.name,
                    lat: realLat,
                    lng: realLng
                  });
                }
              }
            }

                        // Alerta de Choque / Vibração
            const shockEvent = t['alarm.shock']?.value || t['alarm.vibration']?.value || t['vibration.event']?.value;
            if (shockEvent && isAlarmAllowed(v, 'choque', v.settings?.shockNotify)) {
               addNotification({
                  title: '📳 Alerta de Vibração / Choque',
                  message: `O sensor de vibração de ${v.name} foi disparado! Possível tentativa de violação ou colisão.`,
                  type: 'system',
                  severity: 'warning',
                  vehicleId: v.id,
                  vehicleName: v.name,
                  lat: realLat,
                  lng: realLng
                });
            }
            // Alerta de Excesso de Velocidade (respeita o limite real da via atual)
            const freshRoadInfo = getCachedRoadSpeed(realLat, realLng, v.iconType);
            const isSmartMode = v.settings?.smartSpeedMode !== false;
            const activeSpeedLimit = isSmartMode
              ? (freshRoadInfo?.speedLimit || null)
              : (v.settings?.speedLimit || null);
            if (
              activeSpeedLimit !== null &&
              realSpeed > activeSpeedLimit + 3 &&
              (v.speed || 0) <= activeSpeedLimit + 3
            ) {
              if (isAlarmAllowed(v, 'velocidade', v.settings?.speedNotify !== false)) {
                addNotification({
                  title: '⚡ Excesso de Velocidade Detectado',
                  message: `O veículo ${v.name} atingiu ${realSpeed} km/h (Limite real da via${freshRoadInfo?.roadName ? `: ${freshRoadInfo.roadName}` : ''}: ${activeSpeedLimit} km/h).`,
                  type: 'speed',
                  severity: 'warning',
                  vehicleId: v.id,
                  vehicleName: v.name,
                  lat: realLat,
                  lng: realLng
                });
              }
            }

            // --- ALERTA MODO ÂNCORA / ANTI-FURTO ---
            if (v.settings?._alarmArmed) {
              const isAnchorViolated = ignition || realSpeed > 2 || deltaKm > 0.03;
              if (isAnchorViolated) {
                newStatus = 'Alarm';
                startLoopingAlarmSound();
                if (v.status !== 'Alarm') {
                  addNotification({
                    title: '🚨 ALERTA ANTI-FURTO! MODO ÂNCORA VIOLADO',
                    message: `ATENÇÃO! O veículo ${v.name} detectou movimento ou partida não autorizada enquanto estava ANCORADO!`,
                    type: 'command',
                    severity: 'critical',
                    vehicleId: v.id,
                    vehicleName: v.name,
                    lat: realLat,
                    lng: realLng
                  });
                }
              }
            }

            const flespiDirection = t['position.direction']?.value ?? t['position.course']?.value;
            const realHeading = typeof flespiDirection === 'number' && flespiDirection > 0
              ? flespiDirection
              : (deltaKm > 0.001 ? calculateBearing(v.lat, v.lng, realLat, realLng) : (v.heading || 0));

            const isMoving = realSpeed >= 4 && ignition;
            // Filtro leve apenas para micro-ruído estacionário (< 3m) após primeira leitura ao vivo;
            // caso contrário, sempre atualiza a coordenada exata vinda do GPS/Flespi.
            const isMicroJitterOnly = Boolean(v.lastTelemetryTime) && !ignition && rawPositionDeltaKm > 0 && rawPositionDeltaKm <= 0.003;
            const hasCoordinatesChanged = hasValidRealCoords && (v.lat !== realLat || v.lng !== realLng) && !isMicroJitterOnly;

            const flespiConnected = Boolean(device.connected);

            if (
              hasCoordinatesChanged ||
              v.speed !== realSpeed ||
              v.status !== newStatus ||
              v.satellites !== realSatellites ||
              v.hdop !== realHdop ||
              v.batteryLevel !== batteryLevel ||
              v.externalVoltage !== externalVoltage ||
              v.powerCut !== isPowerCut ||
              v.heading !== realHeading ||
              v.lastTelemetryTime !== latestTs ||
              v.flespiConnected !== flespiConnected ||
              deltaKm > 0
            ) {
              anyChanged = true;
              
              const cachedRoad = getCachedRoadSpeed(realLat, realLng, v.iconType);
              if (cachedRoad && cachedRoad.speedLimit) {
                newSettings.detectedRoadSpeed = cachedRoad.speedLimit;
              }

              if (realLat && realLng && newStatus !== 'Offline') {
                getRealRoadSpeedLimit(realLat, realLng, v.iconType).then((roadInfo) => {
                  if (roadInfo && roadInfo.speedLimit) {
                    setVehicles(prev => prev.map(currentV => {
                      if (currentV.id === v.id && currentV.settings?.detectedRoadSpeed !== roadInfo.speedLimit) {
                        return {
                          ...currentV,
                          settings: {
                            ...(currentV.settings || DEFAULT_VEHICLE_SETTINGS),
                            detectedRoadSpeed: roadInfo.speedLimit
                          }
                        };
                      }
                      return currentV;
                    }));
                  }
                }).catch(() => {});
              }
              
              const updatedV = {
                ...v,
                lat: isMicroJitterOnly ? v.lat : realLat,
                lng: isMicroJitterOnly ? v.lng : realLng,
                speed: realSpeed,
                status: newStatus,
                heading: isMicroJitterOnly ? v.heading : realHeading,
                satellites: realSatellites,
                hdop: realHdop,
                batteryLevel: batteryLevel ?? v.batteryLevel,
                externalVoltage: externalVoltage ?? v.externalVoltage,
                powerCut: isPowerCut,
                lastTelemetryTime: latestTs,
                flespiConnected,
                totalMileage: newTotalMileage,
                dailyMileage: newDailyMileage,
                color: getVehicleDynamicColor({ status: newStatus, speed: realSpeed }),
                settings: newSettings
              };
              
              // Keep real-time position, speed, battery and status updated in memory and local storage
              return updatedV;
            }
            return v;
          });

          if (anyChanged) {
            const updatedById = new Map(nextVehicles.map(v => [v.id, v]));
            setVehicles((prev: Vehicle[]) => {
              const merged = prev.map(v => updatedById.get(v.id) || v);
              try {
                localStorage.setItem('app_vehicles_cache', JSON.stringify(merged));
              } catch (e) {}
              return merged;
            });
          }

          // Extra safety scan for blocked cars: inspect recent Flespi messages so even a brief 1-second crank between polls triggers notification
          const blockedList = currentVehicles.filter(v => Boolean(v.settings?.isBlocked) && Boolean(v.trackerNumber));
          if (!isPublicView && blockedList.length > 0 && (Date.now() - lastBlockedMsgScanWallMsRef.current >= 4500)) {
            lastBlockedMsgScanWallMsRef.current = Date.now();
            try {
              const msgQuery = encodeURIComponent(JSON.stringify({ count: 25, reverse: true }));
              const msgRes = await fetch(`https://flespi.io/gw/devices/all/messages?data=${msgQuery}`, {
                headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` }
              });
              const msgData = await msgRes.json();
              if (msgData && Array.isArray(msgData.result)) {
                const nowSecMsg = Date.now() / 1000;
                blockedList.forEach(bv => {
                  const trackerClean = String(bv.trackerNumber || '').trim();
                  const lastInfo = lastBlockedAlertRef.current[bv.id] || { eventTs: 0, wallMs: 0 };
                  const matchingAttempt = msgData.result.find((m: any) => {
                    const mIdent = String(m.ident || '').trim();
                    const mDevId = String(m['device.id'] || '').trim();
                    if (mIdent !== trackerClean && mDevId !== trackerClean) return false;
                    const mTs = Number(m.timestamp || m['server.timestamp'] || 0);
                    if (!mTs || (nowSecMsg - mTs) > 120 || mTs <= lastInfo.eventTs) return false;
                    const msgIgn = Boolean(
                      m['engine.ignition.status'] ||
                      m['ignition.status'] ||
                      m['vehicle.ignition.status'] ||
                      m['can.engine.ignition.status'] ||
                      m['engine.ignition.on'] ||
                      m['io.ignition'] ||
                      m['input.ignition'] ||
                      m['io.acc'] ||
                      m['acc.status'] ||
                      m['acc'] ||
                      m['din.1'] ||
                      m['din.2'] ||
                      m['input.1'] ||
                      m['input.2'] ||
                      m['io.1'] ||
                      m['io.2'] ||
                      m['ignition'] ||
                      m['alarm.acc.status']
                    );
                    const mAlarm = String(m['alarm.code'] || m['event.code'] || m['alarm.type'] || '').toLowerCase();
                    const hasAlarmAttempt = /acc|ignition|illegal|start|engine/.test(mAlarm);
                    return msgIgn || hasAlarmAttempt || Number(m['position.speed'] || 0) >= 4;
                  });

                  if (matchingAttempt) {
                    const mTs = Number(matchingAttempt.timestamp || matchingAttempt['server.timestamp'] || Math.floor(nowSecMsg));
                    const mLat = Number(matchingAttempt['position.latitude']) || bv.lat;
                    const mLng = Number(matchingAttempt['position.longitude']) || bv.lng;
                    triggerBlockedStartNotification(bv, mLat, mLng, mTs);
                  }
                });
              }
            } catch {}
          }
        }
      } catch (err) {
        console.warn("Flespi background poll warn (ignorado):", err);
      }
    };

    let lastFullOdometerSyncMs = 0;
    const odometerPriorKmCache = new Map<string, number>();

    // Sincroniza nome real e calcula KM diário e Hodômetro real diretamente das mensagens GPS do Flespi
    const syncFlespiDevicesAndOdometer = async () => {
      if (!Capacitor.isNativePlatform()) return;
      try {
        const res = await fetch(`https://flespi.io/gw/devices/all`, {
          headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` }
        });
        const dData = await res.json();
        if (!dData?.result || !Array.isArray(dData.result)) return;

        // Sync names always
        const currentList = vehiclesRef.current;
        setVehicles(prev => {
          let nameChanged = false;
          const updated = prev.map(v => {
            const trackerClean = String(v.trackerNumber || '').trim();
            const matched = dData.result.find((d: any) =>
              (d.configuration?.ident && String(d.configuration.ident).trim() === trackerClean) ||
              (d.id && String(d.id).trim() === trackerClean)
            );
            if (matched && matched.name && typeof matched.name === 'string' && matched.name.trim() !== '' && matched.name.trim() !== v.name) {
              nameChanged = true;
              return { ...v, name: matched.name.trim() };
            }
            return v;
          });
          if (nameChanged) {
            try { localStorage.setItem('app_vehicles_cache', JSON.stringify(updated)); } catch {}
            return updated;
          }
          return prev;
        });

        // Throttle heavy message queries to once every 5 minutes (300000ms) to prevent rate limits
        const nowWall = Date.now();
        if (nowWall - lastFullOdometerSyncMs < 300000) {
          return;
        }
        lastFullOdometerSyncMs = nowWall;

        const nowD = new Date();
        const todayStartTs = Math.floor(new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate(), 0, 0, 0).getTime() / 1000);
        const nowSec = Math.floor(nowWall / 1000);
        const todayKey = getLocalTodayKey();
        const minFields = 'timestamp,position.latitude,position.longitude,position.valid';

        const computedByVehicleId = new Map<string, { dailyMileage?: number; totalMileage?: number }>();

        for (const v of currentList) {
          const trackerClean = String(v.trackerNumber || '').trim();
          const matched = dData.result.find((d: any) =>
            (d.configuration?.ident && String(d.configuration.ident).trim() === trackerClean) ||
            (d.id && String(d.id).trim() === trackerClean)
          );
          if (!matched) continue;

          const updateEntry: { dailyMileage?: number; totalMileage?: number } = {};

          // 1. Buscar mensagens GPS de hoje (desde 00:00 local) para KM Diário real
          try {
            const todayQuery = encodeURIComponent(JSON.stringify({ from: todayStartTs, to: nowSec, fields: minFields }));
            const todayRes = await fetch(`https://flespi.io/gw/devices/${matched.id}/messages?data=${todayQuery}`, {
              headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` }
            });
            const todayJson = await todayRes.json();
            const todayMsgs = Array.isArray(todayJson?.result) ? todayJson.result : [];
            const todayKm = computeRealDistanceFromFlespiMessages(todayMsgs);
            updateEntry.dailyMileage = todayKm;

            // 2. Calcular Odômetro Total real
            const isCalibrated = Boolean(v.settings?.odometerCalibrated);
            const baseKm = Number(v.settings?.odometerBaseKm ?? v.totalMileage ?? 0);
            const baseTs = Number(v.settings?.odometerBaseTs || 0);

            if (isCalibrated && baseTs > 0) {
              if (baseTs >= todayStartTs) {
                const postBaseMsgs = todayMsgs.filter((m: any) => Number(m.timestamp || m['server.timestamp'] || 0) >= baseTs);
                const postBaseKm = computeRealDistanceFromFlespiMessages(postBaseMsgs);
                updateEntry.totalMileage = Number((baseKm + postBaseKm).toFixed(1));
              } else {
                const cacheKey = `${v.id}:${baseTs}:${todayStartTs}`;
                let priorKm = odometerPriorKmCache.get(cacheKey);
                if (priorKm === undefined) {
                  const priorFrom = Math.max(baseTs, todayStartTs - 30 * 86400);
                  const priorQuery = encodeURIComponent(JSON.stringify({ from: priorFrom, to: todayStartTs, fields: minFields }));
                  const priorRes = await fetch(`https://flespi.io/gw/devices/${matched.id}/messages?data=${priorQuery}`, {
                    headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` }
                  });
                  const priorJson = await priorRes.json();
                  priorKm = computeRealDistanceFromFlespiMessages(Array.isArray(priorJson?.result) ? priorJson.result : []);
                  odometerPriorKmCache.set(cacheKey, priorKm);
                }
                updateEntry.totalMileage = Number((baseKm + priorKm + todayKm).toFixed(1));
              }
            } else {
              // Sem calibração manual do painel: usa soma real do histórico GPS (últimos 30 dias até hoje) + hoje
              const cacheKey = `${v.id}:uncal:${todayStartTs}`;
              let historyBeforeTodayKm = odometerPriorKmCache.get(cacheKey);
              if (historyBeforeTodayKm === undefined) {
                const histFrom = todayStartTs - 30 * 86400;
                const histQuery = encodeURIComponent(JSON.stringify({ from: histFrom, to: todayStartTs, fields: minFields }));
                const histRes = await fetch(`https://flespi.io/gw/devices/${matched.id}/messages?data=${histQuery}`, {
                  headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` }
                });
                const histJson = await histRes.json();
                historyBeforeTodayKm = computeRealDistanceFromFlespiMessages(Array.isArray(histJson?.result) ? histJson.result : []);
                odometerPriorKmCache.set(cacheKey, historyBeforeTodayKm);
              }
              updateEntry.totalMileage = Number((historyBeforeTodayKm + todayKm).toFixed(1));
            }
          } catch {}

          if (updateEntry.dailyMileage !== undefined || updateEntry.totalMileage !== undefined) {
            computedByVehicleId.set(v.id, updateEntry);
          }
        }

        if (computedByVehicleId.size > 0) {
          setVehicles(prev => {
            let changed = false;
            const updated = prev.map(v => {
              const info = computedByVehicleId.get(v.id);
              if (!info) return v;
              const nextName = v.name;
              const nextDaily = info.dailyMileage !== undefined ? info.dailyMileage : v.dailyMileage;
              const nextTotal = info.totalMileage !== undefined ? info.totalMileage : v.totalMileage;
              if (nextName !== v.name || nextDaily !== v.dailyMileage || nextTotal !== v.totalMileage) {
                changed = true;
                return {
                  ...v,
                  name: nextName,
                  dailyMileage: nextDaily,
                  totalMileage: nextTotal,
                  settings: {
                    ...(v.settings || DEFAULT_VEHICLE_SETTINGS),
                    lastMileageDate: todayKey
                  }
                };
              }
              return v;
            });
            if (changed) {
              try {
                localStorage.setItem('app_vehicles_cache', JSON.stringify(updated));
              } catch {}
              return updated;
            }
            return prev;
          });
        }
      } catch (e) {}
    };

    // Run initial sync immediately
    fetchRealTimeFlespi();
    syncFlespiDevicesAndOdometer();

    // Poll every 6 seconds for real-time live telemetry (rate-limit safe)
    const fastInterval = setInterval(() => {
      fetchRealTimeFlespi();
    }, 6000);

    // Reconcile Flespi device names & exact GPS odometer every 3 minutes (180000ms)
    const odometerInterval = setInterval(() => {
      syncFlespiDevicesAndOdometer();
    }, 180000);

    // Instant refresh when user returns to or unlocks the app
    let appStateHandle: any = null;
    if (Capacitor.isNativePlatform()) {
      try {
        appStateHandle = CapApp.addListener('appStateChange', ({ isActive }) => {
          if (isActive) {
            console.log('[App Resume] App brought to foreground, fetching fresh telemetry immediately');
            fetchRealTimeFlespi();
            syncFlespiDevicesAndOdometer();
          }
        });
      } catch (e) {}
    }

    return () => {
      clearInterval(fastInterval);
      clearInterval(odometerInterval);
      if (appStateHandle && typeof appStateHandle.then === 'function') {
        appStateHandle.then((h: any) => h.remove?.()).catch(() => {});
      }
    };
  }, [setVehicles, isPublicView, linkAccessState]);

  // --- MONITOR DE REINICIALIZAÇÃO PROGRAMADA POR HORÁRIO & WATCHDOG GPRS ---
  useEffect(() => {
    if (isPublicView) return;
    const watchdogInterval = setInterval(() => {
      const now = new Date();
      const currentHours = String(now.getHours()).padStart(2, '0');
      const currentMinutes = String(now.getMinutes()).padStart(2, '0');
      const currentTimeStr = `${currentHours}:${currentMinutes}`;
      const todayDateStr = now.toISOString().split('T')[0];
      const nowMs = Date.now();

      vehicles.forEach(v => {
        // 1. REINÍCIO EM HORÁRIO ESPECÍFICO (Agendamento diário)
        if (v.settings?.scheduledRebootEnabled && v.settings?.scheduledRebootTime) {
          if (v.settings.scheduledRebootTime === currentTimeStr && v.settings.lastScheduledRebootDate !== todayDateStr) {
            console.log(`[Agendamento de Reinício] Disparando reinício programado para ${v.name} (${currentTimeStr})...`);
            const pwd = v.settings?.smsPassword || '123456';
            const imei = v.trackerNumber || v.phoneNumber || '';
            sendFlespiCommand(imei, `reset${pwd}`, v.name);

            addNotification({
              title: '🔄 Reinício Programado Executado',
              message: `O rastreador de ${v.name} foi reiniciado automaticamente conforme o agendamento das ${currentTimeStr}.`,
              type: 'command',
              severity: 'info',
              vehicleId: v.id,
              vehicleName: v.name,
              lat: v.lat,
              lng: v.lng
            });

            handleUpdateVehicle({
              ...v,
              settings: {
                ...(v.settings || {}),
                lastScheduledRebootDate: todayDateStr
              } as any
            });
          }
        }

        // 2. WATCHDOG GPRS: REINICIAR SE FICAR X MINUTOS SEM CONEXÃO REAL
        if (v.settings?.gprsWatchdogEnabled) {
          const configuredTimeoutMin = Number(v.settings.gprsWatchdogTimeoutMinutes) || 15;
          const isParked = v.status === 'IgnitionOff' || v.status === 'Stopped';
          // Se o veículo está estacionado e o rastreador segue conectado no Flespi,
          // não dispara alerta falso (aparelhos estacionados enviam apenas a cada 30 min / 1h).
          if (isParked && v.flespiConnected) {
            return;
          }

          // Quando estacionado/desconectado, respeita o ciclo mínimo de repouso de 45 min
          // para não confundir hibernação normal (30 min) com queda de sinal.
          const effectiveTimeoutMin = isParked ? Math.max(configuredTimeoutMin, 45) : configuredTimeoutMin;
          const timeoutMs = effectiveTimeoutMin * 60 * 1000;
          const lastTs = v.lastTelemetryTime ? (v.lastTelemetryTime > 1e11 ? v.lastTelemetryTime : v.lastTelemetryTime * 1000) : 0;

          if (lastTs > 0) {
            const elapsedMs = nowMs - lastTs;
            if (elapsedMs >= timeoutMs) {
              const lastRebootTs = v.settings.lastWatchdogRebootTimestamp || 0;
              const cooldownMs = 20 * 60 * 1000; // Cooldown mínimo de 20 minutos entre tentativas de watchdog

              if (nowMs - lastRebootTs >= cooldownMs) {
                const elapsedMin = Math.round(elapsedMs / 60000);
                console.log(`[Watchdog GPRS] ${v.name} está sem conexão há ${elapsedMin} min (limite efetivo: ${effectiveTimeoutMin} min). Disparando reinício de recuperação...`);
                
                const pwd = v.settings?.smsPassword || '123456';
                const imei = v.trackerNumber || v.phoneNumber || '';
                sendFlespiCommand(imei, `reset${pwd}`, v.name);

                addNotification({
                  title: '⚠️ Watchdog GPRS: Reinício Automático',
                  message: `${v.name} ficou ${elapsedMin} min sem sinal GPRS (limite: ${effectiveTimeoutMin} min). Comando de reinício e redefinição de socket enviado automaticamente.`,
                  type: 'command',
                  severity: 'warning',
                  vehicleId: v.id,
                  vehicleName: v.name,
                  lat: v.lat,
                  lng: v.lng
                });

                handleUpdateVehicle({
                  ...v,
                  settings: {
                    ...(v.settings || {}),
                    lastWatchdogRebootTimestamp: nowMs
                  } as any
                });
              }
            }
          }
        }
      });
    }, 15000);

    return () => clearInterval(watchdogInterval);
  }, [vehicles]);

  const handleForceCommunication = async () => {
    setIsCommunicating(true);
    setCommunicationSuccess(false);

    try {
      const forceQuery = encodeURIComponent(JSON.stringify({ count: 40, reverse: true }));
      const response = await fetch(`https://flespi.io/gw/devices/all/messages?data=${forceQuery}`, {
        headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` }
      });
      const data = await response.json();
      if (data && data.result && Array.isArray(data.result)) {
        const messagesByIdent = new Map<string, any[]>();
        for (const msg of data.result) {
          if (msg.ident) {
            const key = String(msg.ident);
            if (!messagesByIdent.has(key)) {
              messagesByIdent.set(key, []);
            }
            messagesByIdent.get(key)!.push(msg);
          }
        }

        setVehicles((prevVehicles: Vehicle[]) => {
          const updated = prevVehicles.map((v) => {
            const devMessages = v.trackerNumber ? messagesByIdent.get(String(v.trackerNumber)) : null;
            if (devMessages && devMessages.length > 0) {
              const parsed = parseFlespiDeviceData(devMessages, v);
              if (parsed) {
                const updatedVehicle: Vehicle = {
                  ...v,
                  lat: parsed.lat || v.lat,
                  lng: parsed.lng || v.lng,
                  speed: parsed.speed,
                  status: parsed.status,
                  satellites: parsed.satellites,
                  hdop: parsed.hdop,
                  batteryLevel: parsed.batteryLevel,
                  externalVoltage: parsed.externalVoltage
                };
                if (handleUpdateVehicle) {
                  try { handleUpdateVehicle(updatedVehicle); } catch(e) {}
                }
                return updatedVehicle;
              }
            }
            return v;
          });

          try {
            localStorage.setItem('app_vehicles_cache', JSON.stringify(updated));
          } catch (e) {}

          return updated;
        });
      }
    } catch (e) {
      console.error("Force communication error:", e);
    }

    setIsCommunicating(false);
    setCommunicationSuccess(true);

    const count = vehicles.length;
    showToast(`⚡ Telemetria e localização de cada um dos ${count} veículos atualizados com os rastreadores reais!`);

    addNotification({
      type: 'command',
      title: 'Localização Real Atualizada',
      message: `Sinal GPS sincronizado ao vivo para todos os veículos da frota.`,
      severity: 'info'
    });

    setTimeout(() => setCommunicationSuccess(false), 3000);
  };

  
  useEffect(() => {
    if (editingVehicle && editingVehicle.id === 'new' && editingVehicle.trackerNumber && editingVehicle.trackerNumber.length > 3) {
      // Auto-pull real coordinates from Flespi if found
      if (editingVehicle.lat === -23.5505 && editingVehicle.lng === -46.6333) {
        fetchFlespiLocation(editingVehicle.trackerNumber).then(loc => {
          if (loc) {
            setEditingVehicle((prev: any) => {
              if (prev && prev.id === 'new' && prev.trackerNumber === editingVehicle.trackerNumber) {
                return {
                  ...prev,
                  lat: loc.lat,
                  lng: loc.lng,
                  speed: loc.speed,
                  status: loc.speed > 2 ? 'Moving' : (loc.ignition ? 'IgnitionOn' : 'IgnitionOff')
                };
              }
              return prev;
            });
          }
        });
      }
    }
  }, [editingVehicle?.trackerNumber, editingVehicle?.id]);

  const openModal = (vehicle: Vehicle, mode: 'details' | 'settings' | 'position' | 'emergency' = 'details') => {
    const populatedSettings: VehicleSettings = {
      ...DEFAULT_VEHICLE_SETTINGS,
      ...(vehicle.settings || {}),
      isBlocked: Boolean(vehicle.settings?.isBlocked),
      pendingBlock: Boolean(vehicle.settings?.pendingBlock),
      timezone: vehicle.settings?.timezone || DEFAULT_VEHICLE_SETTINGS.timezone,
      mileageDisplayUnit: vehicle.settings?.mileageDisplayUnit || DEFAULT_VEHICLE_SETTINGS.mileageDisplayUnit,
      accNotify: vehicle.settings?.accNotify !== undefined ? vehicle.settings.accNotify : DEFAULT_VEHICLE_SETTINGS.accNotify,
      turningAngle: (vehicle.settings?.turningAngle !== undefined && vehicle.settings?.turningAngle !== null && vehicle.settings.turningAngle !== 0) 
        ? vehicle.settings.turningAngle 
        : DEFAULT_VEHICLE_SETTINGS.turningAngle,
      alarmSendingTimes: vehicle.settings?.alarmSendingTimes || DEFAULT_VEHICLE_SETTINGS.alarmSendingTimes,
      sensitivity: vehicle.settings?.sensitivity || DEFAULT_VEHICLE_SETTINGS.sensitivity,
      alarmSettings: vehicle.settings?.alarmSettings || DEFAULT_VEHICLE_SETTINGS.alarmSettings,
      drivingBehaviorSetting: vehicle.settings?.drivingBehaviorSetting || DEFAULT_VEHICLE_SETTINGS.drivingBehaviorSetting,
      oilCalibration: vehicle.settings?.oilCalibration || DEFAULT_VEHICLE_SETTINGS.oilCalibration,
      tankVolumeLiters: vehicle.settings?.tankVolumeLiters || DEFAULT_VEHICLE_SETTINGS.tankVolumeLiters,
      initialMileageMeters: vehicle.settings?.initialMileageMeters !== undefined ? vehicle.settings.initialMileageMeters : DEFAULT_VEHICLE_SETTINGS.initialMileageMeters,
      smsPassword: vehicle.settings?.smsPassword ?? DEFAULT_VEHICLE_SETTINGS.smsPassword,
      authorizationNumber: vehicle.settings?.authorizationNumber ?? DEFAULT_VEHICLE_SETTINGS.authorizationNumber,
      speakerSwitch: vehicle.settings?.speakerSwitch !== undefined ? vehicle.settings.speakerSwitch : DEFAULT_VEHICLE_SETTINGS.speakerSwitch,
      bluetoothSwitch: vehicle.settings?.bluetoothSwitch !== undefined ? vehicle.settings.bluetoothSwitch : DEFAULT_VEHICLE_SETTINGS.bluetoothSwitch,
      economicalMode: vehicle.settings?.economicalMode || DEFAULT_VEHICLE_SETTINGS.economicalMode,
      speedLimit: vehicle.settings?.speedLimit || DEFAULT_VEHICLE_SETTINGS.speedLimit,
      smartSpeedMode: vehicle.settings?.smartSpeedMode !== undefined ? vehicle.settings.smartSpeedMode : DEFAULT_VEHICLE_SETTINGS.smartSpeedMode,
      detectedRoadSpeed: vehicle.settings?.detectedRoadSpeed || DEFAULT_VEHICLE_SETTINGS.detectedRoadSpeed
    };

    setEditingVehicle({
      ...vehicle,
      settings: populatedSettings
    });
    setModalMode(mode || 'details'); // Abre no modo solicitado
    setShowDeleteConfirm(false);
  };
  
  const closeModal = () => {
    setEditingVehicle(null);
    setModalMode(null);
    setShowDeleteConfirm(false);
  };
  
  if (isPublicView && linkAccessState === 'checking') {
    return (
      <div className="fixed inset-0 w-full h-full bg-slate-950 text-white flex flex-col items-center justify-center p-6 text-center">
        <div className="w-14 h-14 rounded-2xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center mb-4 animate-pulse">
          <Radio className="w-7 h-7 text-blue-400" />
        </div>
        <h2 className="text-lg font-extrabold tracking-tight">Verificando acesso do link...</h2>
        <p className="text-xs text-slate-400 mt-1.5 max-w-xs">
          Confirmando autorização antes de conectar aos veículos.
        </p>
      </div>
    );
  }

  if (isPublicView && linkAccessState === 'revoked') {
    return (
      <div className="fixed inset-0 w-full h-full bg-slate-950 text-white flex flex-col items-center justify-center p-6 text-center">
        <div className="max-w-sm w-full bg-slate-900/90 border border-red-500/40 rounded-3xl p-6 shadow-2xl space-y-4">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-red-500/20 border border-red-500/40 flex items-center justify-center text-3xl">
            🔒
          </div>
          <div className="space-y-2">
            <h2 className="text-xl font-black text-white tracking-tight">Link Desativado</h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              Este link antigo foi desativado porque um novo link de visualização foi gerado.
            </p>
            <p className="text-xs text-red-300 font-semibold bg-red-950/60 border border-red-800/50 rounded-xl px-3 py-2">
              A conexão com os veículos não é mais permitida através deste link. Solicite o novo link ao administrador.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
      <div className="fixed inset-0 w-full h-full font-sans flex overflow-hidden bg-gray-50 max-w-[100vw]">

      {/* Overlay Backdrop for Mobile - Hidden in public or car mode */}
      {!isPublicSingleView && !isCarBrowserMode && sidebarOpen && (
        <div 
          className="fixed inset-0 bg-black/40 z-40 md:hidden backdrop-blur-sm"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar Global - Hidden in public or car mode */}
      {!isPublicSingleView && !isCarBrowserMode && (
        <div className={`
          fixed md:relative top-0 left-0 h-full z-50 md:z-40
          ${sidebarOpen ? 'translate-x-0 w-64 md:w-64 border-r border-gray-200' : '-translate-x-full w-64 md:w-0 md:translate-x-0 md:border-r-0'} 
          bg-white flex-shrink-0 transition-all duration-300 overflow-hidden flex flex-col shadow-xl md:shadow-sm
        `}>
        <div className="p-4 border-b border-gray-800 flex items-center justify-between h-16 shrink-0 bg-slate-950">
          <div 
            className="flex items-center space-x-3 cursor-pointer hover:opacity-80 transition-opacity"
            onClick={() => setShowVersionModal(true)}
          >
            <div className="bg-white rounded-xl shadow-md p-0.5 flex items-center justify-center overflow-hidden w-10 h-10 shrink-0 border border-slate-700">
              <img src="/assets/aistudio/IMG-20261024-WA0125_4a3e8485.jpg" alt="GKD Mobility" className="w-full h-full object-contain rounded-lg" />
            </div>
            <div>
              <h1 className="text-sm font-extrabold text-white leading-tight">GKD Mobility</h1>
              <p className="text-[11px] font-medium text-slate-400">GKD.R.V.1.0.0</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800 transition-colors md:hidden"
            title="Fechar menu"
          >
            ✕
          </button>
        </div>
          

            <div className="p-4 space-y-1 flex-grow overflow-y-auto overflow-x-hidden min-w-[16rem]">
            <h2 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-3 mt-2">Módulos</h2>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'rastreamento' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('rastreamento'); setSidebarOpen(false); }}
            >
              <span className="text-lg">🗺️</span> <span>Rastreamento</span>
            </button>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'dashboard' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('dashboard'); setSidebarOpen(false); }}
            >
              <LayoutDashboard className="w-5 h-5 text-blue-600" /> <span>Painel Geral</span>
            </button>
            <button 
              className="w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors text-gray-700 hover:bg-blue-50 hover:text-blue-700 cursor-pointer font-medium"
              onClick={(e) => { 
                e.preventDefault(); 
                e.stopPropagation(); 
                handleOpenDirectTimeline(selectedVehicle || vehicles[0] || null);
              }}
            >
              <span className="text-lg">⏱️</span> <span>Linha do Tempo</span>
            </button>
            <button 
              className="w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors text-gray-700 hover:bg-blue-50 hover:text-blue-700 cursor-pointer font-medium"
              onClick={(e) => { 
                e.preventDefault(); 
                e.stopPropagation(); 
                setShowCarBrowserModal(true);
                setSidebarOpen(false);
              }}
            >
              <span className="text-lg">🚗</span> <span>Link do Carro (Multimídia)</span>
            </button>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'historico' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('historico'); setSidebarOpen(false); }}
            >
              <span className="text-lg">🗓️</span> <span>Histórico</span>
            </button>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'ferramentas' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('ferramentas'); setSidebarOpen(false); }}
            >
              <Settings className="w-5 h-5 text-gray-500" /> <span>Ferramentas</span>
            </button>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'dados' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('dados'); setSidebarOpen(false); }}
            >
              <Database className="w-5 h-5 text-indigo-600" /> <span>Dados & Telemetria</span>
            </button>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'intervalo_gps' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('intervalo_gps'); setSidebarOpen(false); }}
            >
              <Clock className="w-5 h-5 text-blue-600" /> <span>Intervalo GPS (Flespi)</span>
            </button>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'cercas' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('cercas'); setSidebarOpen(false); }}
            >
              <Target className="w-5 h-5 text-indigo-600" /> <span>Cercas Virtuais</span>
            </button>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'registros' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('registros'); setSidebarOpen(false); }}
            >
              <span className="text-lg">🎙️</span> <span>Registrador & Agregações</span>
            </button>

            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'motoristas' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('motoristas'); setSidebarOpen(false); }}
            >
              <span className="text-lg">👤</span> <span>Motoristas & Eco-Driving</span>
            </button>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'caixa_preta' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('caixa_preta'); setSidebarOpen(false); }}
            >
              <ShieldAlert className="w-5 h-5 text-red-600" /> <span>Caixa Preta & Perícia</span>
            </button>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'relatorios' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('relatorios'); setSidebarOpen(false); }}
            >
              <span className="text-lg">📊</span> <span>Consumo, Relatórios & SOS</span>
            </button>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'notificacoes' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('notificacoes'); setSidebarOpen(false); }}
            >
              <Bell className="w-5 h-5 text-blue-600" /> <span>Central de Notificações</span>
            </button>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'permissoes' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('permissoes'); setSidebarOpen(false); }}
            >
              <Smartphone className="w-5 h-5 text-indigo-600" /> <span>Permissões do App</span>
            </button>
            <button 
              className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center space-x-3 transition-colors ${activeModule === 'ajuda' ? 'bg-blue-50 text-blue-700 font-medium' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveModule('ajuda'); setSidebarOpen(false); }}
            >
              <HelpCircle className="w-5 h-5 text-gray-500" /> <span>Ajuda</span>
            </button>


            <div className="mt-8 mb-4">
              <input 
                type="text" 
                placeholder="Buscar por nome, placa, número ou chip..." 
                className="w-full p-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>

            {/* Bloco de Veículos Cadastrados */}
            <div className="space-y-2">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-1.5">
                  <h2 className="text-xs font-bold text-gray-400 uppercase tracking-wider">Veículos</h2>
                  <span className="text-[10px] font-bold bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full">
                    {vehicles.length}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button 
                    type="button"
                    onClick={() => setIsMultiSelectMode(!isMultiSelectMode)}
                    className={`text-xs px-2 py-1 rounded transition-colors font-medium cursor-pointer ${
                      isMultiSelectMode 
                        ? 'bg-blue-600 text-white font-bold shadow-xs' 
                        : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                    }`}
                    title={isMultiSelectMode ? "Desativar seleção de múltiplos veículos" : "Ativar seleção de múltiplos veículos para enquadrar juntos"}
                  >
                    {isMultiSelectMode ? '✓ Múltiplos' : '☑ Vários'}
                  </button>
                  <button 
                    onClick={() => openModal({
                      id: 'new', iconType: 'car', color: '#3b82f6', name: '', licensePlate: '', status: 'IgnitionOff', trackerNumber: '', phoneNumber: '', speed: 0, fuel: 100, lat: -23.5505 + (Math.random() - 0.5) * 0.05, lng: -46.6333 + (Math.random() - 0.5) * 0.05, sharpTurns: 0, harshBraking: 0, totalMileage: 0, dailyMileage: 0,
                      settings: {
                        ...DEFAULT_VEHICLE_SETTINGS
                      }
                    }, 'details')}
                    className="text-xs bg-blue-100 text-blue-700 px-2 py-1 rounded hover:bg-blue-200 transition-colors font-medium cursor-pointer"
                  >
                    + Veículo
                  </button>
                </div>
              </div>

              {/* Barra de controle de multi-seleção */}
              {(isMultiSelectMode || selectedVehicleIds.length > 0) && (
                <div className="bg-blue-50 border border-blue-200 p-2 rounded-xl flex items-center justify-between gap-1.5 text-xs mb-2 animate-in fade-in">
                  <span className="font-semibold text-blue-800 text-[11px]">
                    {selectedVehicleIds.length > 0 ? `${selectedVehicleIds.length} selecionado(s)` : 'Marque os veículos'}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleSelectAllVehicles}
                      className="px-2 py-0.5 bg-white border border-blue-300 text-blue-700 rounded text-[10px] font-bold hover:bg-blue-100 cursor-pointer"
                      title="Selecionar todos os veículos"
                    >
                      Todos
                    </button>
                    {selectedVehicleIds.length > 0 && (
                      <button
                        type="button"
                        onClick={handleClearVehicleSelection}
                        className="px-2 py-0.5 bg-white border border-gray-300 text-gray-600 rounded text-[10px] font-bold hover:bg-gray-100 cursor-pointer"
                        title="Limpar seleção"
                      >
                        Limpar
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setActiveModule('rastreamento');
                        setSidebarOpen(false);
                      }}
                      className="px-2 py-0.5 bg-blue-600 text-white rounded text-[10px] font-bold hover:bg-blue-700 shadow-xs cursor-pointer flex items-center gap-0.5"
                      title="Ver e auto-ajustar zoom no mapa"
                    >
                      <span>🎯</span> Ver Mapa
                    </button>
                  </div>
                </div>
              )}

              {vehicles.filter(v => ((v.name || '').toLowerCase().includes(searchTerm.toLowerCase()) || (v.licensePlate || '').toLowerCase().includes(searchTerm.toLowerCase()) || (v.trackerNumber || '').toLowerCase().includes(searchTerm.toLowerCase()) || (v.phoneNumber || '').toLowerCase().includes(searchTerm.toLowerCase()))).map((v: any) => {
                const isSelectedInList = selectedVehicleIds.includes(v.id) || selectedVehicle?.id === v.id;
                return (
                <div 
                  key={v.id}
                  className={`w-full text-left p-3 rounded-lg border transition-all group cursor-pointer relative ${
                    isSelectedInList 
                      ? 'bg-blue-50 border-blue-400 ring-1 ring-blue-300 shadow-xs' 
                      : 'bg-gray-50 border-gray-100 hover:border-blue-300 hover:shadow-sm'
                  }`}
                  onClick={(e) => { 
                    e.preventDefault(); 
                    if (isMultiSelectMode) {
                      handleToggleVehicleSelection(v.id);
                    } else {
                      handleListItemClick(v); 
                    }
                  }}
                  onDoubleClick={(e) => { e.preventDefault(); handleListItemClick(v); }}
                >
                  <div className="flex justify-between items-start mb-1">
                    <div className="flex items-center gap-2">
                      <div 
                        className="flex items-center cursor-pointer p-0.5"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleVehicleSelection(v.id);
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={selectedVehicleIds.includes(v.id)}
                          onChange={() => {}}
                          className="w-3.5 h-3.5 rounded text-blue-600 border-gray-300 focus:ring-blue-500 cursor-pointer"
                          title="Selecionar para rastrear e enquadrar no mapa"
                        />
                      </div>
                      <div className="p-1.5 bg-white rounded-md shadow-sm border border-gray-100 flex-shrink-0">
                        <VehicleIcon iconType={v.iconType} color={getVehicleDynamicColor(v)} size={16} photoUrl={v.photoUrl} onClick={(e: any) => { e.stopPropagation(); if (v.photoUrl) setPhotoViewerUrl(v.photoUrl); }} />
                      </div>
                      <span className="font-semibold text-sm text-gray-800 flex items-center gap-1.5">
                        {v.name}
                        {v.settings?.isBlocked && (
                          <span className="text-[9px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded-full font-bold flex items-center gap-0.5 border border-red-200">
                            🔒 BLOQUEADO
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className={`w-2.5 h-2.5 rounded-full ${
                        v.status === 'Offline' || v.status === 'NoBattery' ? 'bg-red-600 animate-pulse' :
                        v.status === 'Moving' || v.status === 'IgnitionOn' ? 'bg-blue-600 animate-pulse' :
                        'bg-emerald-500'
                      }`} title={
                        v.status === 'Offline' || v.status === 'NoBattery' ? 'Sem sinal de internet (Offline)' :
                        v.status === 'Moving' || v.status === 'IgnitionOn' ? 'Ligado' :
                        'Com sinal de internet (Desligado)'
                      } />
                    </div>
                  </div>
                  <div className="flex justify-between items-end">
                    <div className="flex flex-col gap-1 items-start">
                      <span className="text-xs text-gray-500 font-mono bg-gray-200 px-1.5 py-0.5 rounded">{v.licensePlate || 'Sem placa'}</span>
                      {v.powerCut || v.status === 'NoBattery' || v.status === 'Offline' ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-red-100 text-red-700 border border-red-200 animate-pulse flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-red-600"></span>
                          🔴 Sem Sinal de Internet
                        </span>
                      ) : (v.speed && v.speed > 0) || v.status === 'Moving' || v.status === 'IgnitionOn' ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-blue-100 text-blue-700 border border-blue-200 flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-blue-600 animate-pulse"></span>
                          🔵 Ligado {v.speed && v.speed >= 4 ? `(${Math.round(v.speed)} km/h)` : ''}
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1" title="Veículo desligado, rastreador conectado com sinal de internet">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                          🟢 Com Sinal de Internet
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenDirectTimeline(v);
                        }}
                        title="Abrir Linha do Tempo deste veículo diretamente no mapa"
                        className="p-1 text-blue-600 hover:text-blue-800 hover:bg-blue-100 rounded transition-colors text-xs font-bold"
                      >
                        ⏱️
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          openModal(v, 'details');
                        }}
                        title="Configurações"
                        className="p-1 text-gray-400 hover:text-blue-600 hover:bg-white rounded transition-colors"
                      >
                        <Settings className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingVehicle(v);
                          setShowDeleteConfirm(true);
                        }}
                        title="Excluir Veículo"
                        className="p-1 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                      {v.speed >= 10 && (
                        <span className={`text-[11px] font-mono font-bold px-1.5 py-0.5 rounded flex items-center gap-1 ${
                        v.speed > (v.settings?.smartSpeedMode ? (v.settings?.detectedRoadSpeed || 60) : (v.settings?.speedLimit || 60))
                          ? 'bg-red-100 text-red-700 border border-red-300 animate-pulse'
                          : 'bg-blue-50 text-blue-700 border border-blue-100'
                       }`}>
                          ⚡ {Math.round(v.speed)} km/h
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
              {vehicles.length === 0 && (
                <div className="text-center py-6 text-gray-400 text-sm">Nenhum veículo cadastrado</div>
              )}
            </div>

          </div>
          </div>
        )}
        {/* Main Content Area */}
        <div className="flex-1 flex flex-col overflow-hidden relative min-w-0 h-full">
          {!isPublicSingleView && !isCarBrowserMode && (
            <header className="bg-white border-b px-3 sm:px-4 py-2 sm:py-2.5 flex justify-between items-center z-10 shadow-sm shrink-0">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              {/* Menu Hamburger Toggle */}
              <button 
                type="button"
                onClick={() => setSidebarOpen(!sidebarOpen)} 
                className="p-2 rounded-xl bg-gray-50 hover:bg-blue-50 text-gray-700 hover:text-blue-700 transition-colors border border-gray-200 shadow-sm shrink-0 flex items-center justify-center cursor-pointer"
                title={sidebarOpen ? "Recolher Menu Lateral" : "Abrir Menu Lateral"}
                aria-label="Menu"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              </button>

              {activeModule !== 'rastreamento' && (
                <button
                  type="button"
                  onClick={() => setActiveModule('rastreamento')}
                  className="flex items-center justify-center p-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl shadow-sm hover:shadow transition-all cursor-pointer shrink-0"
                  title="Voltar ao Mapa de Rastreamento"
                  aria-label="Voltar ao Mapa"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}

              <h2 className="text-sm sm:text-base md:text-lg font-bold text-gray-800 capitalize truncate">
                {activeModule === 'dashboard' ? 'Painel Geral' : activeModule === 'rastreamento' ? 'Rastreamento' : activeModule === 'historico' ? 'Histórico' : activeModule === 'ferramentas' ? 'Ferramentas' : activeModule === 'dados' ? 'Dados & Telemetria' : activeModule === 'cercas' ? 'Cercas Virtuais' : activeModule === 'registros' ? 'Registrador & Agregações' : activeModule === 'notificacoes' ? 'Central de Notificações' : activeModule === 'motoristas' ? 'Motoristas & Eco-Driving' : activeModule === 'caixa_preta' ? 'Caixa Preta & Perícia' : activeModule === 'relatorios' ? 'Consumo, Relatórios & SOS' : activeModule === 'permissoes' ? 'Permissões do App' : 'Ajuda'}
              </h2>
            </div>

            <div className="flex items-center gap-2 shrink-0 ml-auto">
              {/* Voice Alert Toggle Button */}
              <button
                type="button"
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); toggleVoiceAlerts(); }}
                className={`p-2 rounded-xl transition-all border flex items-center justify-center shadow-sm cursor-pointer ${voiceAlertsEnabled ? 'bg-emerald-50 text-emerald-600 border-emerald-300 hover:bg-emerald-100' : 'bg-gray-50 text-gray-400 border-gray-200 hover:bg-gray-100'}`}
                title={voiceAlertsEnabled ? 'Alertas por voz ATIVADOS (Clique para silenciar)' : 'Alertas por voz SILENCIADOS (Clique para ativar)'}
              >
                <span className="text-base">{voiceAlertsEnabled ? '🔊' : '🔇'}</span>
              </button>

              {/* Notification Bell Icon */}
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); setShowNotificationDrawer(!showNotificationDrawer); }}
                  className="relative p-2 rounded-xl bg-gray-50 hover:bg-blue-50 text-gray-700 hover:text-blue-600 transition-all border border-gray-200 flex items-center justify-center shadow-sm cursor-pointer"
                  title="Central de Notificações e Alertas"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                  </svg>
                  {notifications.filter(n => !n.read).length > 0 && (
                    <span className="absolute -top-1 -right-1 bg-red-600 text-white font-extrabold text-[10px] w-5 h-5 rounded-full flex items-center justify-center border-2 border-white shadow-md animate-bounce">
                      {notifications.filter(n => !n.read).length}
                    </span>
                  )}
                </button>
              </div>
            </div>
            </header>
          )}
          
          <main className="flex-1 flex flex-col overflow-hidden relative min-h-0 h-full">
            {/* HUD Bar exclusivo para Navegador do Carro / Multimídia (Frota ou Individual) */}
            {(isCarBrowserMode || isPublicSingleView) && (
              <div className="w-full shrink-0 z-30 pointer-events-auto flex items-center justify-between gap-2 bg-slate-900/95 backdrop-blur-xl px-2.5 sm:px-4 py-2 border-b border-slate-700/80 text-white shadow-lg animate-fadeIn">
                {/* Left: Brand & Live Indicator */}
                <div className="flex items-center gap-2.5 shrink-0">
                  <div className="w-8 h-8 rounded-xl bg-blue-600/30 border border-blue-500/40 flex items-center justify-center text-lg">
                    🚗
                  </div>
                  <div className="hidden min-[500px]:flex flex-col">
                    <span className="text-xs font-black tracking-tight text-white flex items-center gap-1.5">
                      GKD Mobility <span className="text-[10px] text-blue-400 font-semibold">| {isPublicSingleView && vehicles[0] ? vehicles[0].name : 'Multimídia do Carro'}</span>
                    </span>
                    <span className="text-[10px] text-emerald-400 flex items-center gap-1 font-bold">
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                      {isPublicSingleView && vehicles[0]?.licensePlate ? `Placa ${vehicles[0].licensePlate} • Ao Vivo` : 'Ao Vivo • Rastreando Frota'}
                    </span>
                  </div>
                </div>

                {/* Center: Car Quick Switcher for in-dash touchscreen */}
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                  {vehicles.map((v) => {
                    const isFocused = selectedVehicle?.id === v.id;
                    const speed = Math.round(v.speed || 0);
                    const isOffline = v.status === 'Offline' || v.status === 'NoBattery';
                    const isLigado = !isOffline && (v.status === 'Moving' || v.status === 'IgnitionOn' || speed >= 4);

                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => handleSelectVehicle(v)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2 shrink-0 cursor-pointer ${
                          isFocused 
                            ? 'bg-blue-600 text-white shadow-lg ring-2 ring-blue-400/50' 
                            : 'bg-slate-800/80 text-slate-200 hover:bg-slate-700 hover:text-white border border-slate-700'
                        }`}
                      >
                        <span className={`w-2.5 h-2.5 rounded-full ${isOffline ? 'bg-red-500 animate-pulse' : isLigado ? 'bg-blue-500 animate-pulse' : 'bg-emerald-400'}`} />
                        <span>{v.name}</span>
                        <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                          isFocused 
                            ? 'bg-blue-700 text-white' 
                            : isOffline 
                            ? 'bg-red-900/60 text-red-300' 
                            : isLigado 
                            ? 'bg-blue-900/60 text-blue-300' 
                            : 'bg-emerald-900/60 text-emerald-300'
                        }`}>
                          {isOffline ? 'Sem Sinal' : isLigado ? (speed >= 4 ? `${speed} km/h` : 'Ligado') : 'Com Sinal'}
                        </span>
                      </button>
                    );
                  })}
                  
                  {vehicles.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        handleSelectVehicle(null);
                      }}
                      className={`px-2.5 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1 shrink-0 cursor-pointer ${
                        !selectedVehicle ? 'bg-blue-600 text-white shadow-md' : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700 border border-slate-700'
                      }`}
                      title="Enquadrar todos os carros no mapa"
                    >
                      <span>🗺️</span>
                      <span className="hidden sm:inline">Ambos</span>
                    </button>
                  )}
                </div>

                {/* Right: Fullscreen Toggle */}
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      if (!document.fullscreenElement) {
                        document.documentElement.requestFullscreen().catch(() => {});
                      } else {
                        document.exitFullscreen().catch(() => {});
                      }
                    }}
                    className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white transition-colors border border-slate-700 text-xs font-bold cursor-pointer"
                    title="Alternar Tela Cheia na Central Multimídia"
                  >
                    <span className="hidden sm:inline mr-1 text-[11px]">Tela Cheia</span> ⛶
                  </button>
                </div>
              </div>
            )}

            <div className="flex-1 min-h-0 relative w-full h-full">
            {flespiError && (
              <div className="absolute top-4 left-1/2 -translate-x-1/2 z-[9000] bg-red-600 text-white px-6 py-3 rounded-lg shadow-xl flex items-center gap-3 animate-fadeIn">
                <AlertTriangle className="w-5 h-5" />
                <div>
                  <p className="font-bold text-sm">Problema na Telemetria</p>
                  <p className="text-xs opacity-90">{flespiError}. Atualize o FLESPI_TOKEN no código.</p>
                </div>
              </div>
            )}
            {activeModule === 'rastreamento' && (
              <div className="absolute inset-0 flex flex-col">
                <FleetTracker 
                  vehicles={vehicles} 
                  selectedVehicle={selectedVehicle} 
                  selectedVehicleIds={selectedVehicleIds}
                  onSelectVehicleIds={setSelectedVehicleIds}
                  onMarkerClick={(v) => handleSelectVehicle(v)}
                  onMarkerDoubleClick={(v) => !isPublicView && openModal(v, v.settings?.isBlocked ? 'emergency' : 'details')}
                  onSelectVehicle={(v) => handleSelectVehicle(v)}
                  onUpdateVehicle={(updated) => handleUpdateVehicle(updated)}
                  onMapClick={() => { setSidebarOpen(false); handleSelectVehicle(null); }} 
                  activeRoute={activeRoute}
                  onOpenHistorico={() => setActiveModule('historico')}
                  onOpenTimeline={(v, dateStr) => handleOpenDirectTimeline(v, dateStr)}
                  timelineDate={timelineDate}
                  onChangeTimelineDate={(d) => handleOpenDirectTimeline(selectedVehicle, d)}
                  isPlayingPlayback={isPlayingPlayback}
                  onTogglePlayback={() => setIsPlayingPlayback(!isPlayingPlayback)}
                  onSeekPlayback={(idx) => {
                    setIsPlayingPlayback(false);
                    setPlaybackIndex(idx);
                  }}
                  playbackSpeed={playbackSpeed}
                  onChangePlaybackSpeed={(spd) => setPlaybackSpeed(spd)}
                  recordingPoints={recordingPoints}
                  playbackIndex={playbackIndex}
                  onCloseActiveRoute={() => {
                    setActiveRoute(null);
                    handleStopPlayback();
                  }}
                  geofences={geofences}
                  isCreatingGeofence={isCreatingGeofence}
                  onGeofenceCreateClick={(lat, lng) => {
                    setNewGeofenceCenter({ lat, lng });
                    setIsCreatingGeofence(false);
                  }}
                  onShareVehicle={(v) => setSharingVehicle(v)}
                  isPublicView={isPublicView}
                />
              </div>
            )}
            {activeModule === 'dashboard' && <Dashboard vehicles={vehicles} onBackToMap={() => setActiveModule('rastreamento')} onShareVehicle={(v) => setSharingVehicle(v)} />}
            {activeModule === 'historico' && <HistoricoModule vehicles={vehicles} fetchFlespiHistory={fetchFlespiHistory} setActiveRoute={setActiveRoute} setActiveModule={setActiveModule} setSidebarOpen={setSidebarOpen} showToast={showToast} />}
            {activeModule === 'ferramentas' && (
              <TerminalTools setActiveModule={setActiveModule} 
                onOpenRouteManager={() => setIsRouteManagerOpen(true)} 
                vehicles={vehicles} 
                handleUpdateVehicle={handleUpdateVehicle} 
                showToast={showToast} 
                addNotification={addNotification}
                onBackToMap={() => setActiveModule('rastreamento')}
                triggerDualDispatch={(commandName, smsCommand, phoneNumber, vehicleName) => {
                  setDualDispatchData({
                    isOpen: true,
                    commandName,
                    smsCommand,
                    phoneNumber,
                    vehicleName
                  });
                  
                  // Tenta enviar comando real via GPRS (Flespi) automaticamente se houver IMEI
                  const matchedVehicle = vehicles.find((v: any) => v.name === vehicleName || v.phoneNumber === phoneNumber || v.trackerNumber === phoneNumber);
                  if (matchedVehicle && matchedVehicle.trackerNumber) {
                    sendFlespiCommand(matchedVehicle.trackerNumber, smsCommand);
                  }
                }}
                messageController={{
                  setSelectedVehicleForMessage: setSelectedVehicleForMessage,
                  selectedVehicleForMessage: selectedVehicleForMessage,
                  setShowMessageModal: setShowMessageModal,
                  showMessageModal: showMessageModal
                }}
              />
            )}
            {activeModule === 'ajuda' && (
              <HelpModule
                vehicles={vehicles}
                setVehicles={setVehicles}
                handleDeleteVehicle={handleDeleteVehicle}
                clearNotifications={clearNotifications}
                showToast={showToast}
                onBackToMap={() => setActiveModule('rastreamento')}
              />
            )}
            {activeModule === 'dados' && <DadosModule vehicles={vehicles} onUpdateVehicle={handleUpdateVehicle} onBackToMap={() => setActiveModule('rastreamento')} />}
            
            {activeModule === 'registros' && (
              <RegistradorModule
                vehicles={vehicles}
                onOpenListenModal={(vehicleId) => {
                  setActiveModule('ferramentas');
                  if (showToast) showToast('🎙️ Abrindo Registrador & Escuta In-App no Terminal de Ferramentas...');
                }}
                showToast={showToast}
                onBackToMap={() => setActiveModule('rastreamento')}
              />
            )}

            {activeModule === 'notificacoes' && (
              <NotificationCenterModule
                notifications={notifications}
                vehicles={vehicles}
                onUpdateVehicle={handleUpdateVehicle}
                clearNotifications={clearNotifications}
                markAllNotificationsAsRead={markAllNotificationsAsRead}
                addNotification={addNotification}
                showToast={showToast}
                onBackToMap={() => setActiveModule('rastreamento')}
                requestNotificationPermission={requestNotificationPermission}
                notificationPermissionStatus={notificationPermissionStatus}
                requestBatteryOptimizationExemption={requestBatteryOptimizationExemption}
              />
            )}

            {activeModule === 'motoristas' && (
              <MotoristasModule
                vehicles={vehicles}
                fetchFlespiHistory={fetchFlespiHistory}
                onUpdateVehicle={handleUpdateVehicle}
                onBackToMap={() => setActiveModule('rastreamento')}
                showToast={showToast}
              />
            )}

            {activeModule === 'caixa_preta' && (
              <CaixaPretaModule
                vehicles={vehicles}
                onBackToMap={() => setActiveModule('rastreamento')}
                showToast={showToast}
              />
            )}

            {activeModule === 'relatorios' && (
              <RelatoriosConsumoModule
                vehicles={vehicles}
              />
            )}

            {activeModule === 'permissoes' && (
              <PermissoesModule
                vehicles={vehicles}
                onBackToMap={() => setActiveModule('rastreamento')}
                showToast={showToast}
              />
            )}
            </div>
          </main>
        </div>



        {!isPublicSingleView && (
          <RouteManagerModal
            isOpen={isRouteManagerOpen}
            onClose={() => setIsRouteManagerOpen(false)}
          vehicles={vehicles}
          recordingPoints={recordingPoints}
          isRecording={isRecording}
          onStartRecording={() => {
            setRecordingPoints([]);
            setIsRecording(true);
          }}
          onStopRecording={() => setIsRecording(false)}
          onSelectRouteForMap={(route) => {
            setActiveRoute(route);
            setPlaybackIndex(null);
            setIsPlayingPlayback(false);
          }}
          onStartPlayback={handleStartPlayback}
          onStopPlayback={handleStopPlayback}
          isPlayingPlayback={isPlayingPlayback}
          activeRoute={activeRoute}
        />
      )}

        {/* Modal de Versão e Sobre o App */}
        {showVersionModal && (
          <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[1000] backdrop-blur-sm p-4">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden flex flex-col relative">
              <button onClick={() => setShowVersionModal(false)} className="absolute top-4 right-4 text-gray-400 hover:text-gray-800 bg-gray-100 hover:bg-gray-200 rounded-full p-2 transition-colors">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path></svg>
              </button>
              <div className="p-8 pb-6 flex flex-col items-center text-center bg-gradient-to-b from-slate-50 to-white">
                <div className="w-24 h-24 rounded-2xl bg-white flex items-center justify-center mb-4 shadow-xl shadow-slate-200 border border-slate-100 p-2 overflow-hidden">
                  <img src="/assets/aistudio/IMG-20261024-WA0125_4a3e8485.jpg" alt="GKD Mobility Logo" className="w-full h-full object-contain" />
                </div>
                <h2 className="text-2xl font-black text-slate-900 tracking-tight">GKD Mobility</h2>
                <div className="mt-2 inline-flex items-center px-3 py-1 rounded-full bg-slate-100 text-slate-800 text-xs font-bold tracking-wider">
                  VERSÃO GKD.R.V.1.0.0
                </div>
              </div>
              <div className="px-8 pb-8 text-center">
                <p className="text-sm text-gray-600 leading-relaxed">
                  Plataforma avançada para rastreamento de veículos em tempo real. Oferece controle total da frota, histórico detalhado de trajetos, comandos remotos via rede e monitoramento inteligente de telemetria.
                </p>
                <div className="mt-6 pt-6 border-t border-gray-100">
                  <p className="text-xs text-gray-400">© 2026 GKD Mobility. Todos os direitos reservados.</p>
                </div>
              </div>
            </div>
          </div>
        )}

        {editingVehicle && (
          <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[1000] backdrop-blur-sm">
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-md max-h-[90vh] overflow-hidden flex flex-col">
              {editingVehicle.photoUrl && editingVehicle.id !== 'new' && (
                <div className="w-full h-40 relative bg-gray-100 shrink-0">
                  <img src={editingVehicle.photoUrl} alt="Foto" className="w-full h-full object-cover" />
                  <div className="absolute inset-0 bg-gradient-to-t from-white via-transparent to-transparent opacity-90" />
                </div>
              )}
              <div className="p-6 overflow-y-auto">
              <div className="flex justify-between items-center mb-4">
                <h2 className="text-xl font-bold text-gray-800">{editingVehicle.id === 'new' ? 'Novo Cadastro' : `Editar ${editingVehicle.name}`}</h2>
              </div>
              <div className="grid grid-cols-4 bg-gray-100 p-1 rounded-xl mb-6 gap-1">
                <button
                  type="button"
                  className={`py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1 cursor-pointer ${modalMode === 'position' ? 'bg-white shadow text-blue-700' : 'text-gray-500 hover:text-gray-800'}`}
                  onClick={() => setModalMode('position')}
                >
                  <span>📍</span> Posição
                </button>
                <button
                  type="button"
                  className={`py-2 text-xs font-black rounded-lg transition-all flex items-center justify-center gap-1 cursor-pointer ${modalMode === 'emergency' ? 'bg-red-600 shadow text-white ring-2 ring-red-400/40' : 'text-red-600 hover:bg-red-50'}`}
                  onClick={() => setModalMode('emergency')}
                >
                  <span className="animate-pulse">🚨</span> Bloqueio
                </button>
                <button
                  type="button"
                  className={`py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1 cursor-pointer ${modalMode === 'settings' ? 'bg-white shadow text-slate-800' : 'text-gray-500 hover:text-gray-800'}`}
                  onClick={() => setModalMode('settings')}
                >
                  <span>⚙️</span> Ajustes
                </button>
                <button
                  type="button"
                  className={`py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1 cursor-pointer ${modalMode === 'details' ? 'bg-white shadow text-gray-800' : 'text-gray-500 hover:text-gray-800'}`}
                  onClick={() => setModalMode('details')}
                >
                  <span>📝</span> Cadastro
                </button>
              </div>
                {modalMode === 'position' && (
                  <div className="bg-gradient-to-br from-blue-50/70 to-indigo-50/50 border border-blue-200 rounded-xl p-4 space-y-4">
                    <div className="flex items-center justify-between border-b border-blue-100 pb-2.5">
                      <div>
                        <h3 className="font-bold text-gray-800 text-sm flex items-center gap-1.5">
                          <span className="text-blue-600">📍</span> Dados de Posicionamento
                        </h3>
                        <p className="text-[11px] text-gray-500">
                          {editingVehicle.type === 'pessoa' ? 'Status e Localização da Pessoa' : 'Status e Localização do Veículo'}
                        </p>
                      </div>
                      <span className={`text-[10px] font-bold px-2.5 py-1 rounded-full flex items-center gap-1 ${
                        editingVehicle.status !== 'Offline'
                          ? 'bg-green-100 text-green-700 border border-green-300'
                          : 'bg-red-100 text-red-700 border border-red-200'
                      }`}>
                        <span className={`w-2 h-2 rounded-full ${editingVehicle.status !== 'Offline' ? 'bg-green-500 animate-pulse' : 'bg-red-500'}`}></span>
                        {editingVehicle.status !== 'Offline' ? 'Conectado 🟢' : 'Sem Sinal 🔴'}
                      </span>
                    </div>

                    {/* Power Cut Alert Banner if detected */}
                    {(editingVehicle.powerCut || editingVehicle.status === 'NoBattery') && (
                      <div className="bg-red-600 text-white p-3 rounded-xl border border-red-700 flex items-start justify-between gap-2 shadow-md">
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="w-5 h-5 shrink-0 text-yellow-300 mt-0.5" />
                          <div className="flex-1 text-[11px] leading-tight">
                            <strong className="block text-xs font-black tracking-wide uppercase text-yellow-200">⚠️ CORTE DE ENERGIA DETECTADO!</strong>
                            <span className="text-red-100 text-[10px]">Alimentação principal (12V) do veículo foi sinalizada. Se o aparelho estiver ligado normalmente no veículo, clique para limpar este aviso histórico.</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const cleaned = { ...editingVehicle, powerCut: false, status: (editingVehicle.status === 'NoBattery' ? 'IgnitionOff' : editingVehicle.status) };
                            setEditingVehicle(cleaned);
                            handleUpdateVehicle(cleaned);
                            showToast('✅ Alerta de corte de energia limpo com sucesso!');
                          }}
                          className="px-2.5 py-1 bg-white/20 hover:bg-white/30 text-white font-bold text-[10px] rounded-lg transition-colors shrink-0 cursor-pointer"
                        >
                          Limpar Alerta
                        </button>
                      </div>
                    )}

                    {/* Card de Informações do Posicionamento */}
                    <div className="bg-white rounded-xl p-3.5 border border-blue-100 shadow-sm space-y-3">
                      <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                        <span className="text-xs font-bold text-gray-800 flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-blue-500 animate-ping"></span>
                          Posicionamento e Telemetria
                        </span>
                        <span className="text-[10px] text-gray-500 font-mono">
                          Última leitura: {editingVehicle.lastTelemetryTime ? new Date(editingVehicle.lastTelemetryTime * 1000).toLocaleString('pt-BR') : 'Sem registros'}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5 text-xs">
                        {editingVehicle.type === 'pessoa' ? (
                          <div className="bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                            <span className="text-[10px] text-gray-500 font-medium block">Status Online</span>
                            <span className={`font-bold text-xs ${
                              editingVehicle.status !== 'Offline'
                                ? 'text-green-600'
                                : 'text-red-600'
                            }`}>
                              {editingVehicle.status !== 'Offline' ? 'Online 🟢 (Conectado)' : 'Offline 🔴 (Sem sinal)'}
                            </span>
                          </div>
                        ) : (
                          <div className="bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                            <span className="text-[10px] text-gray-500 font-medium block">Velocidade Atual</span>
                            <span className="font-bold text-blue-700 text-xs">
                              {editingVehicle.status === 'Offline' ? 0 : (editingVehicle.speed || 0)} km/h
                            </span>
                          </div>
                        )}

                        {editingVehicle.type === 'pessoa' ? null : (
                          <div className="bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                            <span className="text-[10px] text-gray-500 font-medium block">Status / Ignição</span>
                            <span className={`font-bold text-xs ${
                              editingVehicle.powerCut || editingVehicle.status === 'NoBattery'
                                ? 'text-red-600 font-black'
                                : editingVehicle.status === 'Offline'
                                ? 'text-red-600'
                                : (editingVehicle.speed && editingVehicle.speed > 0) || editingVehicle.status === 'IgnitionOn' || editingVehicle.status === 'Moving'
                                ? 'text-emerald-600'
                                : 'text-gray-600'
                            }`}>
                              {editingVehicle.status === 'Offline'
                                ? 'Sem Sinal (Offline) 🔴'
                                : editingVehicle.powerCut || editingVehicle.status === 'NoBattery'
                                ? '⚡ Corte de Energia (Sem 12V)'
                                : (editingVehicle.speed && editingVehicle.speed > 0)
                                ? `Em Movimento 🚗 (${editingVehicle.speed || 0} km/h)`
                                : editingVehicle.status === 'IgnitionOn'
                                ? 'Ignição Ligada 🟢 (Ligado)'
                                : editingVehicle.status === 'Moving'
                                ? `Em Movimento 🚗 (${editingVehicle.speed || 0} km/h)`
                                : 'Desligado ⚪ (Conectado / Sinal OK 🟢)'}
                            </span>
                          </div>
                        )}

                        <div className="bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                          <span className="text-[10px] text-gray-500 font-medium block">Odômetro Total</span>
                          <span className="font-mono font-bold text-gray-800 text-xs">
                            {Number(editingVehicle.totalMileage || 0).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km
                          </span>
                          <span className="block text-[9px] text-gray-400">
                            {editingVehicle.settings?.odometerCalibrated ? 'Painel calibrado + GPS' : 'Acumulado GPS (30d)'}
                          </span>
                        </div>

                        <div className="bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                          <span className="text-[10px] text-gray-500 font-medium block">KM Rodado Hoje</span>
                          <span className="font-mono font-bold text-blue-700 text-xs">
                            {Number(editingVehicle.dailyMileage || 0).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km
                          </span>
                          <span className="block text-[9px] text-gray-400">Calculado via GPS hoje</span>
                        </div>

                        <div className={`bg-gray-50 p-2.5 rounded-lg border border-gray-100 ${editingVehicle.type === 'pessoa' ? 'col-span-2' : 'col-span-2'}`}>
                          <span className="text-[10px] text-gray-500 font-medium block">{editingVehicle.type === 'pessoa' ? 'Dispositivo / Smartphone' : 'Dispositivo / Rastreador'}</span>
                          <span className="font-mono font-bold text-gray-700 text-xs">
                            {editingVehicle.trackerNumber || (editingVehicle.type === 'pessoa' ? 'GPS do Smartphone' : 'GPS Integrado')}
                          </span>
                        </div>

                        <div className="bg-gray-50 p-2.5 rounded-lg border border-gray-100 col-span-2">
                          <span className="text-[10px] text-gray-500 font-medium block mb-1">Endereço Preciso (Localização Real)</span>
                          <VehicleAddressDisplay lat={editingVehicle.lat} lng={editingVehicle.lng} />
                        </div>
                      </div>
                    </div>
                  </div>
                )}
                {modalMode === 'details' && (
                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-semibold text-gray-700 mb-1">Nome do Veículo</label>
                      <input 
                        type="text" 
                        placeholder="Ex: Gol Branco ou Frota 01" 
                        value={editingVehicle.name} 
                        onChange={e => setEditingVehicle({...editingVehicle, name: e.target.value})} 
                        className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow" 
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-semibold text-gray-700 mb-1">Placa do Veículo</label>
                      <input type="text" value={editingVehicle.licensePlate} onChange={e => setEditingVehicle({...editingVehicle, licensePlate: e.target.value})} className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow uppercase" placeholder="ABC-1234" />
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-semibold text-gray-700 mb-1">Tipo de Ícone</label>
                        <select 
                          value={editingVehicle.iconType || 'car'} 
                          onChange={e => setEditingVehicle({...editingVehicle, iconType: e.target.value as any})} 
                          className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow bg-white text-sm font-medium"
                        >
                          <option value="car">Carro (Padrão)</option>
                          <option value="car-front">Carro (Frente)</option>
                          <option value="truck">Caminhão</option>
                          <option value="bus">Ônibus</option>
                          <option value="motorcycle">Moto</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-semibold text-gray-700 mb-1">Cor Base / Personalizada</label>
                        <div className="flex items-center gap-2">
                          <input 
                            type="color" 
                            value={editingVehicle.color || '#16a34a'} 
                            onChange={e => setEditingVehicle({...editingVehicle, color: e.target.value})} 
                            className="w-10 h-10 rounded-lg border border-gray-300 p-0.5 cursor-pointer shrink-0" 
                          />
                          <span className="text-xs font-mono uppercase text-gray-600 bg-gray-100 px-2 py-1.5 rounded border border-gray-200">
                            {editingVehicle.color || '#16a34a'}
                          </span>
                        </div>
                        <p className="text-[10px] text-gray-500 mt-1">
                          🟢 Verde com sinal de internet • 🔵 Azul ligado • 🔴 Vermelho sem internet
                        </p>
                      </div>
                    </div>

                    <div>
                      <label className="block text-sm font-semibold text-gray-700 mb-1">Foto / Avatar do Ícone</label>
                      <div className="flex gap-2 items-center">
                        <input 
                          type="text" 
                          placeholder="Cole URL ou faça upload abaixo" 
                          value={editingVehicle.photoUrl || ''} 
                          onChange={e => setEditingVehicle({...editingVehicle, photoUrl: e.target.value})} 
                          className="flex-1 border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-xs" 
                        />
                        {editingVehicle.photoUrl && (
                          <button 
                            type="button" 
                            onClick={() => setPhotoViewerUrl(editingVehicle.photoUrl)} 
                            className="px-3 py-2 bg-blue-100 text-blue-700 rounded-lg text-xs font-bold hover:bg-blue-200 shrink-0"
                          >
                            Ver Foto
                          </button>
                        )}
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <label className="cursor-pointer bg-gray-100 hover:bg-gray-200 text-gray-700 px-3 py-1.5 rounded-lg text-xs font-medium border border-gray-300 inline-flex items-center gap-1.5 transition-colors">
                          <span>📁</span> Enviar Arquivo...
                          <input 
                            type="file" 
                            accept="image/*" 
                            className="hidden" 
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) {
                                handleFileUploadAndCompress(file);
                              }
                            }}
                          />
                        </label>
                        {editingVehicle.photoUrl && (
                          <button 
                            type="button" 
                            onClick={() => setEditingVehicle({...editingVehicle, photoUrl: ''})} 
                            className="text-xs text-red-600 hover:bg-red-50 px-2.5 py-1.5 rounded-lg border border-red-200 font-medium transition-colors"
                          >
                            Remover Foto
                          </button>
                        )}
                      </div>
                    </div>

                    <div>
                      <label className="block text-sm font-semibold text-gray-700 mb-1">Status do Sinal / Dispositivo</label>
                      <select value={editingVehicle.status} onChange={e => setEditingVehicle({...editingVehicle, status: e.target.value as any})} className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow bg-white">
                        <option value="IgnitionOn">🟢 Ignição Ligada / Em Movimento</option>
                        <option value="IgnitionOff">⚪ Desligado / Parado</option>
                        <option value="NoBattery">🔴 Sem Bateria / Cabo Cortado</option>
                        <option value="Offline">🔴 Sem Sinal / Offline</option>
                        <option value="Alarm">🚨 Em Alarme / Roubo</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-semibold text-gray-700 mb-1">Rastreador / IMEI <span className="text-xs font-normal text-gray-500">(Opcional)</span></label>
                        <input type="text" placeholder="Ex: 8642940..." value={editingVehicle.trackerNumber} onChange={e => setEditingVehicle({...editingVehicle, trackerNumber: e.target.value})} className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow text-sm" />
                      </div>
                      <div>
                        <label className="block text-sm font-semibold text-gray-700 mb-1">Número do Telefone</label>
                        <input type="text" placeholder="(11) 99999-9999" value={editingVehicle.phoneNumber} onChange={e => setEditingVehicle({...editingVehicle, phoneNumber: e.target.value})} className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow text-sm" />
                      </div>
                    </div>

                    <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <label className="block text-sm font-semibold text-gray-800">Hodômetro Real do Painel (km)</label>
                        {editingVehicle.settings?.odometerCalibrated && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingVehicle({
                                ...editingVehicle,
                                totalMileage: 0,
                                settings: {
                                  ...(editingVehicle.settings || DEFAULT_VEHICLE_SETTINGS),
                                  odometerCalibrated: false,
                                  odometerBaseKm: 0,
                                  odometerBaseTs: 0,
                                  initialMileageMeters: 0
                                }
                              });
                            }}
                            className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
                          >
                            Usar só GPS
                          </button>
                        )}
                      </div>
                      <input
                        type="number"
                        min="0"
                        step="0.1"
                        placeholder="Ex: 45210"
                        value={editingVehicle.totalMileage ?? 0}
                        onChange={e => {
                          const raw = e.target.value;
                          const val = raw === '' ? 0 : Math.max(0, Number(raw) || 0);
                          setEditingVehicle({
                            ...editingVehicle,
                            totalMileage: val,
                            settings: {
                              ...(editingVehicle.settings || DEFAULT_VEHICLE_SETTINGS),
                              odometerCalibrated: val > 0,
                              odometerBaseKm: val,
                              odometerBaseTs: val > 0 ? Math.floor(Date.now() / 1000) : 0,
                              initialMileageMeters: Math.round(val * 1000)
                            }
                          });
                        }}
                        className="w-full border border-blue-300 bg-white rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 outline-none font-mono font-bold text-sm text-gray-900"
                      />
                      <p className="text-[11px] text-gray-600 leading-snug">
                        Digite a quilometragem exata do painel do carro para calibrar o hodômetro. A partir daí, os quilômetros rodados via GPS são somados automaticamente.
                      </p>
                    </div>

                    {editingVehicle.id !== 'new' && (
                      <button
                        type="button"
                        onClick={() => {
                          const v = editingVehicle;
                          const vcard = `BEGIN:VCARD\nVERSION:3.0\nFN:${v.name} (Rastreador GKD)\nTEL;TYPE=CELL:${v.phoneNumber || v.trackerNumber || ''}\nNOTE:Placa: ${v.licensePlate || 'N/D'} - IMEI: ${v.trackerNumber || 'N/D'}\nEND:VCARD`;
                          const blob = new Blob([vcard], { type: 'text/vcard;charset=utf-8' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `${v.name.replace(/[^a-zA-Z0-9]/g, '_')}_agenda.vcf`;
                          document.body.appendChild(a);
                          a.click();
                          document.body.removeChild(a);
                          URL.revokeObjectURL(url);
                          showToast('📇 Contato vCard gerado! Abra o arquivo para buscar e salvar o veículo na agenda do celular.');
                        }}
                        className="w-full mt-3 py-2.5 px-4 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-bold text-xs shadow-sm flex items-center justify-center gap-2 transition-all cursor-pointer"
                      >
                        <span>📇</span> Salvar Veículo na Agenda do Celular (vCard)
                      </button>
                    )}
                  </div>
                )}

                {/* ABA 2: COMANDOS DE EMERGÊNCIA & BLOQUEIO (Corte de Motor) */}
                {modalMode === 'emergency' && (
                  <div className="space-y-4 animate-in fade-in duration-200">
                    <div className="bg-red-50/80 border-2 border-red-300 rounded-2xl p-4 space-y-3 shadow-sm">
                      <div className="flex items-center justify-between border-b border-red-200 pb-2.5">
                        <div className="flex items-center gap-2 text-red-900">
                          <span className="text-xl">🚨</span>
                          <div>
                            <h4 className="text-sm font-black uppercase tracking-wide">Comandos de Emergência & Roubo</h4>
                            <span className="text-[10px] text-red-700 font-medium">Corte de combustível via relé do rastreador</span>
                          </div>
                        </div>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                          editingVehicle.settings?.isBlocked 
                            ? 'bg-red-600 text-white border-red-700 animate-pulse' 
                            : editingVehicle.settings?.pendingBlock
                              ? 'bg-amber-100 text-amber-800 border-amber-300'
                              : 'bg-emerald-100 text-emerald-800 border-emerald-300'
                        }`}>
                          {editingVehicle.settings?.isBlocked 
                            ? '🔒 BLOQUEADO' 
                            : editingVehicle.settings?.pendingBlock 
                              ? '⏳ CORTE AGENDADO' 
                              : '✅ MOTOR LIBERADO'}
                        </span>
                      </div>

                      {editingVehicle.settings?.isBlocked ? (
                        <div className="bg-red-600 text-white p-3 rounded-xl shadow-sm space-y-1">
                          <div className="flex items-center gap-2 font-black text-xs sm:text-sm">
                            <span className="text-lg">🔒</span> CORTE DE COMBUSTÍVEL / MOTOR ATIVO
                          </div>
                          <p className="text-[11px] text-red-100 leading-tight">
                            O relé do rastreador foi acionado para interromper o motor. Para restabelecer o combustível e permitir nova partida, acione o botão verde de desbloqueio abaixo.
                          </p>
                        </div>
                      ) : editingVehicle.settings?.pendingBlock ? (
                        <div className="bg-amber-500 text-white p-3 rounded-xl shadow-sm space-y-1">
                          <div className="flex items-center gap-2 font-black text-xs sm:text-sm">
                            <span className="text-lg">⏳</span> BLOQUEIO SEGURO PROGRAMADO
                          </div>
                          <p className="text-[11px] text-amber-100 leading-tight">
                            Aguardando o condutor desligar a ignição ou o veículo parar em segurança para cortar o motor automaticamente.
                          </p>
                        </div>
                      ) : (
                        <p className="text-xs text-red-950 leading-relaxed font-medium">
                          Para momentos de pânico, suspeita ou furto. Ao clicar em qualquer comando abaixo, uma janela explicativa aparecerá com a descrição do que ele faz antes de você confirmar a execução.
                        </p>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault(); e.stopPropagation();
                            openActionConfirm('unblock', editingVehicle);
                          }}
                          className="col-span-full py-3.5 px-4 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white rounded-xl font-bold text-xs sm:text-sm shadow-md flex items-center justify-center gap-3 border-2 border-emerald-400 cursor-pointer transition-all"
                        >
                          <span className="text-2xl">🔓</span>
                          <div className="text-left">
                            <div className="font-black text-sm sm:text-base">DESBLOQUEIO MANUAL DIRETO (DUPLO ENVIO ⚡)</div>
                            <div className="text-[10px] sm:text-xs font-normal text-emerald-100">Forçar religamento do motor e restauração de combustível agora</div>
                          </div>
                        </button>

                        {editingVehicle.settings?.isBlocked ? (
                          <>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.preventDefault(); e.stopPropagation();
                                openActionConfirm('block_now', editingVehicle);
                              }}
                              className="col-span-full py-2 px-3 bg-red-100 hover:bg-red-200 active:scale-95 text-red-900 rounded-xl font-semibold text-xs border border-red-200 flex items-center justify-center gap-2 cursor-pointer transition-all"
                            >
                              <span>🔁</span> Reenviar Sinal de Corte (GPRS) para o Relé
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.preventDefault(); e.stopPropagation();
                                openActionConfirm('block_now', editingVehicle);
                              }}
                              className="py-3 px-3.5 bg-red-600 hover:bg-red-700 active:scale-95 text-white rounded-xl font-bold text-xs shadow-md flex items-center gap-2.5 border border-red-500 cursor-pointer transition-all"
                            >
                              <span className="text-2xl">🔒</span>
                              <div className="text-left">
                                <div className="font-black text-xs sm:text-sm">BLOQUEIO IMEDIATO</div>
                                <div className="text-[10px] font-normal text-red-100">Corta combustível agora</div>
                              </div>
                            </button>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.preventDefault(); e.stopPropagation();
                                openActionConfirm('safe_block', editingVehicle);
                              }}
                              className={`py-3 px-3.5 active:scale-95 text-white rounded-xl font-bold text-xs shadow-md flex items-center gap-2.5 border cursor-pointer transition-all ${
                                editingVehicle.settings?.pendingBlock
                                  ? 'bg-amber-600 hover:bg-amber-700 border-amber-500 animate-pulse'
                                  : 'bg-amber-500 hover:bg-amber-600 border-amber-400'
                              }`}
                            >
                              <span className="text-2xl">🛡️</span>
                              <div className="text-left">
                                <div className="font-black text-xs sm:text-sm">
                                  {editingVehicle.settings?.pendingBlock ? 'BLOQUEIO AGENDADO' : 'BLOQUEIO SEGURO'}
                                </div>
                                <div className="text-[10px] font-normal text-amber-100">
                                  {editingVehicle.settings?.pendingBlock ? 'Aguardando desligar motor' : 'Corta ao parar ou desligar'}
                                </div>
                              </div>
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Redundância por SMS ou WhatsApp Direto */}
                    <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
                      <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                        <div>
                          <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wide flex items-center gap-1.5">
                            <span>📱</span> Redundância SMS & WhatsApp
                          </h4>
                          <p className="text-[11px] text-slate-500">
                            Disparo direto via chip celular (funciona mesmo sem internet)
                          </p>
                        </div>
                        <span className="text-[10px] text-blue-600 font-mono bg-blue-50 px-2 py-0.5 rounded border border-blue-200 font-bold">
                          Senha: {editingVehicle.settings?.smsPassword || '123456'}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault(); e.stopPropagation();
                            const phone = (editingVehicle.phoneNumber || editingVehicle.trackerNumber || '').replace(/[^0-9]/g, '');
                            const pwd = editingVehicle.settings?.smsPassword || '123456';
                            const cmd = `quickstop${pwd}`;
                            if (!phone) {
                              showToast('⚠️ Informe o número de telefone (Chip) do rastreador nos dados do veículo.');
                              return;
                            }
                            sendFlespiCommand(editingVehicle.trackerNumber || editingVehicle.name, cmd, editingVehicle.name);
                            window.open(`sms:${phone}?body=${encodeURIComponent(cmd)}`, '_self');
                            showToast(`📱 SMS [${cmd}] (Corte Imediato TK303G) para ${phone}`);
                          }}
                          className="text-xs bg-red-600 hover:bg-red-700 text-white py-2.5 px-3 rounded-xl font-bold flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer"
                        >
                          <span>📱</span> SMS Corte Imediato (quickstop)
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault(); e.stopPropagation();
                            const phone = (editingVehicle.phoneNumber || editingVehicle.trackerNumber || '').replace(/[^0-9]/g, '');
                            const pwd = editingVehicle.settings?.smsPassword || '123456';
                            const cmd = `resume${pwd}`;
                            if (!phone) {
                              showToast('⚠️ Informe o número de telefone (Chip) do rastreador nos dados do veículo.');
                              return;
                            }
                            sendFlespiCommand(editingVehicle.trackerNumber || editingVehicle.name, cmd, editingVehicle.name);
                            window.open(`sms:${phone}?body=${encodeURIComponent(cmd)}`, '_self');
                            showToast(`📱 SMS [${cmd}] (Desbloqueio TK303G) para ${phone}`);
                          }}
                          className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 px-3 rounded-xl font-bold flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer"
                        >
                          <span>📱</span> SMS Desbloquear (resume)
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault(); e.stopPropagation();
                            const phone = (editingVehicle.phoneNumber || editingVehicle.trackerNumber || '').replace(/[^0-9]/g, '');
                            const pwd = editingVehicle.settings?.smsPassword || '123456';
                            const cmd = `position${pwd}`;
                            if (!phone) {
                              showToast('⚠️ Informe o número de telefone (Chip) do rastreador nos dados do veículo.');
                              return;
                            }
                            window.open(`sms:${phone}?body=${encodeURIComponent(cmd)}`, '_self');
                            showToast(`📱 SMS [${cmd}] (Posição TK303G) para ${phone}`);
                          }}
                          className="text-xs bg-sky-600 hover:bg-sky-700 text-white py-2.5 px-3 rounded-xl font-bold flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer"
                        >
                          <span>📱</span> SMS Posição (position)
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault(); e.stopPropagation();
                            const phone = (editingVehicle.phoneNumber || editingVehicle.trackerNumber || '').replace(/[^0-9]/g, '');
                            const pwd = editingVehicle.settings?.smsPassword || '123456';
                            const cmd = `monitor${pwd}`;
                            if (!phone) {
                              showToast('⚠️ Informe o número de telefone (Chip) do rastreador nos dados do veículo.');
                              return;
                            }
                            window.open(`sms:${phone}?body=${encodeURIComponent(cmd)}`, '_self');
                            showToast(`🎙️ SMS [${cmd}] (Modo Escuta TK303G) para ${phone}`);
                          }}
                          className="text-xs bg-indigo-600 hover:bg-indigo-700 text-white py-2.5 px-3 rounded-xl font-bold flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer"
                        >
                          <span>🎙️</span> SMS Escuta (monitor)
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* ABA 3: AJUSTES & CONFIGURAÇÕES */}
                {modalMode === 'settings' && (
                  <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1 animate-in fade-in duration-200">
                    {/* Utilitários e Manutenção do Rastreador */}
                    <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3 shadow-sm">
                      <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                        <div className="flex items-center gap-1.5 text-slate-800">
                          <span className="text-lg">⚙️</span>
                          <h4 className="text-xs font-black uppercase tracking-wide">Comandos Utilitários do Aparelho</h4>
                        </div>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">
                          Diagnóstico & Teste
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 leading-snug">
                        Comandos operacionais de rotina, teste e diagnóstico do rastreador. Clique para ler os detalhes antes de executar.
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault(); e.stopPropagation();
                            openActionConfirm('alarm', editingVehicle);
                          }}
                          className="py-3 px-3 bg-blue-600 hover:bg-blue-700 active:scale-95 text-white rounded-xl font-bold text-xs shadow-sm flex flex-col items-center justify-center text-center gap-1 cursor-pointer transition-all"
                        >
                          <span className="text-xl">🔊</span>
                          <span className="font-bold text-xs">Tocar Alarme</span>
                          <span className="text-[9px] text-blue-100 font-normal">Disparar sirene</span>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault(); e.stopPropagation();
                            openActionConfirm('reboot', editingVehicle);
                          }}
                          className="py-3 px-3 bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white rounded-xl font-bold text-xs shadow-sm flex flex-col items-center justify-center text-center gap-1 cursor-pointer transition-all"
                        >
                          <span className="text-xl">🔄</span>
                          <span className="font-bold text-xs">Reiniciar Rastreador</span>
                          <span className="text-[9px] text-indigo-100 font-normal">Reboot do 4G/GPS</span>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault(); e.stopPropagation();
                            openActionConfirm('shutdown', editingVehicle);
                          }}
                          className="py-3 px-3 bg-slate-700 hover:bg-slate-800 active:scale-95 text-white rounded-xl font-bold text-xs shadow-sm flex flex-col items-center justify-center text-center gap-1 cursor-pointer transition-all"
                        >
                          <span className="text-xl">🔌</span>
                          <span className="font-bold text-xs">Suspender / Standby</span>
                          <span className="text-[9px] text-slate-200 font-normal">Modo repouso</span>
                        </button>
                      </div>
                    </div>

                    {/* Legenda de Status do Mapa */}
                    <div className="bg-slate-900 text-white rounded-2xl p-4 flex items-center justify-between gap-3 shadow-sm border border-slate-800">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center shrink-0">
                          <span className="w-3 h-3 rounded-full bg-emerald-400 animate-pulse"></span>
                        </div>
                        <div className="min-w-0">
                          <h4 className="text-xs font-extrabold text-white truncate">Legenda de Status do Mapa</h4>
                          <p className="text-[11px] text-slate-400 truncate">Cores, sinais e contagem ao vivo da frota</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowLegendModal(true)}
                        className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-sm active:scale-95 transition-all cursor-pointer shrink-0"
                      >
                        Ver Legenda
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-semibold text-gray-700 mb-1">Fuso Horário</label>
                        <select 
                          value={editingVehicle.settings?.timezone || '-3'} 
                          onChange={e => setEditingVehicle({...editingVehicle, settings: {...editingVehicle.settings, timezone: e.target.value}})} 
                          className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow bg-white"
                        >
                          <option value="-4">GMT-4 (Manaus)</option>
                          <option value="-3">GMT-3 (Brasília)</option>
                          <option value="-2">GMT-2 (Fernando de Noronha)</option>
                          <option value="0">GMT+0 (Londres)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-semibold text-gray-700 mb-1">Unidade de Medida</label>
                        <select 
                          value={editingVehicle.settings?.mileageDisplayUnit || 'km'} 
                          onChange={e => setEditingVehicle({...editingVehicle, settings: {...editingVehicle.settings, mileageDisplayUnit: e.target.value as any}})} 
                          className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow bg-white"
                        >
                          <option value="km">Quilômetros (km)</option>
                          <option value="miles">Milhas (mi)</option>
                        </select>
                      </div>
                    </div>

                    <div className="border-t pt-4">
                      <h3 className="font-semibold text-gray-800 mb-3 flex items-center gap-2">
                        <Bell className="w-4 h-4 text-blue-600" />
                        Alertas e Notificações Deste Veículo
                      </h3>

                      <div className="space-y-4">
                        {(() => {
                          const raw = editingVehicle.settings?.alarmSettings || 'velocidade,acc,bateria,choque,cerca';
                          const list = raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
                          
                          const toggleAlarmKey = (key: string) => {
                            let newList = [...list];
                            if (newList.includes(key)) {
                              newList = newList.filter(k => k !== key);
                            } else {
                              newList.push(key);
                            }
                            setEditingVehicle({
                              ...editingVehicle,
                              settings: {
                                ...(editingVehicle.settings || {}),
                                alarmSettings: newList.join(','),
                                accNotify: newList.includes('acc'),
                                speedNotify: newList.includes('velocidade'),
                                powerNotify: newList.includes('bateria'),
                                shockNotify: newList.includes('choque'),
                                geofenceNotify: newList.includes('cerca')
                              }
                            });
                          };

                          const options = [
                            { id: 'velocidade', label: '⚡ Excesso de Velocidade' },
                            { id: 'acc', label: '🔑 Ignição / Partida' },
                            { id: 'bateria', label: '🛡️ Corte de Energia (12V)' },
                            { id: 'choque', label: '📳 Choque e Movimento' },
                            { id: 'cerca', label: '📍 Saída de Cerca Virtual' },
                            { id: 'frenagem', label: '🛑 Frenagem Brusca' },
                            { id: 'aceleracao', label: '🚀 Aceleração Repentina' },
                            { id: 'curva', label: '🔄 Curva Acentuada' },
                            { id: 'ocioso', label: '⏸️ Motor Ligado Parado (>5min)' },
                            { id: 'horario', label: '🌙 Uso Fora do Horário' },
                            { id: 'perda_sinal', label: '🌐 Perda de Sinal GPS' },
                            { id: 'ancora_viog', label: '🔒 Violação do Modo Âncora' },
                            { id: 'jammer', label: '🛰️ Bloqueador (Jammer)' },
                            { id: 'combustivel', label: '⛽ Queda de Combustível' },
                            { id: 'sos', label: '🆘 Botão SOS / Pânico' }
                          ];

                          return (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 bg-gray-50 p-3 rounded-2xl border border-gray-200 max-h-64 overflow-y-auto">
                              {options.map(opt => (
                                <label key={opt.id} className="flex items-center gap-2 p-2 bg-white rounded-xl border border-gray-200 cursor-pointer hover:border-blue-300 transition-all">
                                  <input type="checkbox" checked={list.includes(opt.id)} onChange={() => toggleAlarmKey(opt.id)} className="w-4 h-4 text-blue-600 rounded accent-blue-600" />
                                  <span className="text-xs font-bold text-gray-800">{opt.label}</span>
                                </label>
                              ))}
                            </div>
                          );
                        })()}
                      </div>
                    </div>

                    <div className="border-t pt-4">
                      <h3 className="font-semibold text-gray-800 mb-3">Sensores, Curvas e Telemetria</h3>
                      
                      <div className="space-y-3">
                        <div>
                          <label className="block text-sm font-semibold text-gray-700 mb-1">Sensibilidade do Sensor de Movimento</label>
                          <select 
                            value={editingVehicle.settings?.sensitivity || 'medium'} 
                            onChange={e => setEditingVehicle({...editingVehicle, settings: {...editingVehicle.settings, sensitivity: e.target.value}})} 
                            className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow bg-white"
                          >
                            <option value="high">Alta (Detecta leves vibrações e pequenas variações)</option>
                            <option value="medium">Média (Padrão recomendado)</option>
                            <option value="low">Baixa (Apenas movimentos e solavancos bruscos)</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-sm font-semibold text-gray-700 mb-1">Ângulo de Curva / Grau de Virar (Graus)</label>
                          <div className="flex items-center gap-2">
                            <input 
                              type="number" 
                              min="5"
                              max="90"
                              value={editingVehicle.settings?.turningAngle ?? 45} 
                              onChange={e => setEditingVehicle({...editingVehicle, settings: {...editingVehicle.settings, turningAngle: e.target.value === '' ? ('' as any) : Number(e.target.value)}})} 
                              placeholder="45"
                              className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow font-medium" 
                            />
                            <span className="text-gray-500 font-bold px-2 py-2 bg-gray-100 rounded-lg text-sm">graus (°)</span>
                          </div>
                          <p className="text-xs text-gray-500 mt-1">Ângulo mínimo para registrar curvas no mapa (padrão: 45°, editável de 5° a 90°).</p>
                        </div>

                        <div>
                          <label className="block text-sm font-semibold text-gray-700 mb-1">Comportamento do Motorista (Freadas, Curvas e Acelerações)</label>
                          <input 
                            type="text" 
                            value={editingVehicle.settings?.drivingBehaviorSetting ?? 'Curva: 45° | Frenagem: 0.4g | Aceleração: 0.3g'} 
                            onChange={e => setEditingVehicle({...editingVehicle, settings: {...editingVehicle.settings, drivingBehaviorSetting: e.target.value}})} 
                            placeholder="Curva: 45° | Frenagem: 0.4g | Aceleração: 0.3g"
                            className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow" 
                          />
                          <p className="text-xs text-gray-500 mt-1">Parâmetros configurados para detecção de curvas rápidas, frenagens bruscas e arrancadas.</p>
                        </div>

                        <div>
                          <label className="block text-sm font-semibold text-gray-700 mb-1">Calibração de Óleo/Combustível (Fator)</label>
                          <input 
                            type="text" 
                            value={editingVehicle.settings?.oilCalibration ?? '0.85'} 
                            onChange={e => setEditingVehicle({...editingVehicle, settings: {...editingVehicle.settings, oilCalibration: e.target.value}})} 
                            placeholder="0.85"
                            className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow" 
                          />
                          <p className="text-xs text-gray-500 mt-1">Fator de calibração do sensor analógico de combustível (ex: 0.85).</p>
                        </div>

                        <div>
                          <label className="block text-sm font-semibold text-gray-700 mb-1">Volume Total do Tanque (Litros)</label>
                          <input 
                            type="number" 
                            value={editingVehicle.settings?.tankVolumeLiters ?? 55} 
                            onChange={e => setEditingVehicle({...editingVehicle, settings: {...editingVehicle.settings, tankVolumeLiters: Number(e.target.value)}})} 
                            placeholder="55"
                            className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow" 
                          />
                        </div>
                      </div>
                    </div>

                    <div className="border-t pt-4">
                      <h3 className="font-semibold text-gray-800 mb-3">Segurança e Controle do Rastreador</h3>
                      
                      <div className="space-y-3">
                        <div>
                          <label className="block text-sm font-semibold text-gray-700 mb-1">Senha SMS (Rastreador)</label>
                          <input 
                            type="text" 
                            value={editingVehicle.settings?.smsPassword ?? ''} 
                            onChange={e => setEditingVehicle({...editingVehicle, settings: {...editingVehicle.settings, smsPassword: e.target.value}})} 
                            placeholder="Ex: 123456"
                            className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow font-mono" 
                          />
                          <p className="text-xs text-gray-500 mt-1">Senha enviada nos comandos de bloqueio/desbloqueio SMS.</p>
                        </div>

                        <div>
                          <label className="block text-sm font-semibold text-gray-700 mb-1">Número de Autorização (Admin)</label>
                          <input 
                            type="text" 
                            value={editingVehicle.settings?.authorizationNumber ?? ''} 
                            onChange={e => setEditingVehicle({...editingVehicle, settings: {...editingVehicle.settings, authorizationNumber: e.target.value}})} 
                            placeholder="Ex: +5511999999999"
                            className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition-shadow" 
                          />
                          <p className="text-xs text-gray-500 mt-1">Número de telefone autorizado a enviar comandos ao rastreador.</p>
                        </div>
                      </div>
                    </div>

                    <div className="border-t pt-4 pb-2">
                      <h3 className="font-semibold text-gray-800 mb-3">Conectividade e Módulos</h3>
                      
                      <div className="space-y-3">
                        <label className="flex items-center space-x-3 cursor-pointer">
                          <input 
                            type="checkbox" 
                            checked={editingVehicle.settings?.speakerSwitch ?? true}
                            onChange={e => setEditingVehicle({...editingVehicle, settings: {...editingVehicle.settings, speakerSwitch: e.target.checked}})}
                            className="w-5 h-5 text-blue-600 rounded border-gray-300 focus:ring-blue-500"
                          />
                          <div>
                            <span className="block text-sm font-semibold text-gray-800">Alto-falante / Escuta</span>
                            <span className="block text-xs text-gray-500">Ativar módulo de áudio do rastreador</span>
                          </div>
                        </label>

                        <label className="flex items-center space-x-3 cursor-pointer">
                          <input 
                            type="checkbox" 
                            checked={editingVehicle.settings?.bluetoothSwitch || false}
                            onChange={e => setEditingVehicle({...editingVehicle, settings: {...editingVehicle.settings, bluetoothSwitch: e.target.checked}})}
                            className="w-5 h-5 text-blue-600 rounded border-gray-300 focus:ring-blue-500"
                          />
                          <div>
                            <span className="block text-sm font-semibold text-gray-800">Módulo Bluetooth</span>
                            <span className="block text-xs text-gray-500">Ativar leitura de iButton ou sensores BLE</span>
                          </div>
                        </label>
                      </div>
                    </div>
                  </div>
                )}
                <div className="flex justify-between items-center mt-8 pt-4 border-t">
                  {editingVehicle.id !== 'new' ? (
                    <button 
                      onClick={() => setShowDeleteConfirm(true)} 
                      className="px-4 py-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors font-medium border border-transparent hover:border-red-200 flex items-center"
                    >
                      Excluir
                    </button>
                  ) : (
                    <div></div>
                  )}
                  <div className="flex space-x-3">
                    
                    <button onClick={closeModal} className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors font-medium">Cancelar</button>
                    <button 
                      onClick={(e) => { e.preventDefault(); e.stopPropagation();
                        handleUpdateVehicle(editingVehicle, (saved) => {
                          setSelectedVehicle(saved);
                          setActiveModule('rastreamento');
                          showToast(`✅ Odômetro Total (${Math.round(saved.totalMileage || 0)} km) e KM Diário salvos com sucesso!`);
                          closeModal();
                        });
                      }} 
                      className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium shadow-sm cursor-pointer"
                    >
                      Salvar Alterações
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {!isPublicSingleView && showDeleteConfirm && editingVehicle && (
          <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-[1010] backdrop-blur-sm p-4">
            <div className="bg-white p-6 rounded-xl shadow-2xl w-full max-w-sm text-center">
              <h3 className="text-xl font-bold text-gray-800 mb-2">Confirmar Exclusão</h3>
              <p className="text-gray-600 mb-6">Deseja realmente excluir o veículo <strong>{editingVehicle.name}</strong>? Isso apagará todos os dados irreversivelmente.</p>
              <div className="flex justify-center space-x-3">
                <button 
                  onClick={() => setShowDeleteConfirm(false)} 
                  className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors font-medium"
                >
                  Cancelar
                </button>
                <button 
                  onClick={(e) => { e.preventDefault(); e.stopPropagation();
                    handleDeleteVehicle(editingVehicle.id);
                    setShowDeleteConfirm(false);
                    closeModal();
                  }} 
                  className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors font-medium shadow-sm"
                >
                  Sim, Excluir
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Notification Drawer Modal */}
        {!isPublicSingleView && showNotificationDrawer && (
          <div className="fixed inset-0 bg-black/60 flex justify-end z-[1000] backdrop-blur-sm p-0 sm:p-4 animate-fadeIn">
            <div className="bg-white w-full max-w-md h-full sm:h-[90vh] sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden my-auto border border-gray-100">
              
              {/* Header - One UI Style */}
              <div className="bg-white/90 backdrop-blur-md p-4 flex items-center justify-between border-b border-gray-100 shrink-0">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl overflow-hidden shadow-sm border border-blue-100 bg-blue-50 flex items-center justify-center text-blue-600">
                    <Bell className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-black text-lg text-gray-900 tracking-tight flex items-center gap-2">
                      Notificações
                      {notifications.filter(n => !n.read).length > 0 && (
                        <span className="w-2 h-2 rounded-full bg-blue-600 animate-pulse"></span>
                      )}
                    </h3>
                    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">GKD Mobility • Sistema</p>
                  </div>
                </div>
                <button
                  onClick={() => setShowNotificationDrawer(false)}
                  className="p-2 text-gray-400 hover:text-gray-900 rounded-full hover:bg-gray-100 transition-all"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              {/* Notification Permission Request Banner */}
              {notificationPermissionStatus !== 'granted' && (
                <div className="mx-4 mt-4 p-3 bg-blue-50/50 rounded-2xl border border-blue-100 flex items-center justify-between gap-2 text-[11px] text-blue-900 shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-lg">🔔</span>
                    <span className="font-bold truncate">Deseja receber avisos push?</span>
                  </div>
                  <button
                    onClick={requestNotificationPermission}
                    className="bg-blue-600 hover:bg-blue-700 text-white font-black px-3 py-1.5 rounded-xl text-[10px] transition-all shrink-0 shadow-sm"
                  >
                    Ativar
                  </button>
                </div>
              )}

              <div className="px-4 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowNotificationDrawer(false);
                    setActiveModule('notificacoes');
                  }}
                  className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs rounded-xl shadow transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>⚙️</span> Abrir Central de Notificações Completa & Seleção
                </button>
              </div>

              {/* Filter Tabs & Top Actions - One UI Style Pills */}
              <div className="p-4 space-y-3 shrink-0">
                <div className="flex items-center justify-between">
                   <div className="flex bg-gray-100 p-1 rounded-[16px] text-[11px] font-black">
                     <button
                       onClick={() => setNotificationFilter('all')}
                       className={`px-4 py-1.5 rounded-[12px] transition-all ${notificationFilter === 'all' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
                     >
                       Todas
                     </button>
                     <button
                       onClick={() => setNotificationFilter('unread')}
                       className={`px-4 py-1.5 rounded-[12px] transition-all ${notificationFilter === 'unread' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
                     >
                       Não lidas
                     </button>
                     <button
                       onClick={() => setNotificationFilter('critical')}
                       className={`px-4 py-1.5 rounded-[12px] transition-all ${notificationFilter === 'critical' ? 'bg-white text-red-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
                     >
                       Críticos
                     </button>
                   </div>
                   
                   <div className="flex items-center gap-1.5">
                     <button
                       onClick={clearNotifications}
                       className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-full transition-all"
                       title="Limpar tudo"
                     >
                       <Trash2 className="w-4 h-4" />
                     </button>
                     <button
                       onClick={markAllNotificationsAsRead}
                       className="p-2 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-full transition-all"
                       title="Marcar lidas"
                     >
                       <CheckCircle2 className="w-4 h-4" />
                     </button>
                   </div>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    onClick={() => {
                      addNotification({
                        title: '🧪 Notificação Imediata',
                        message: 'O sistema de notificações nativas em tempo real está 100% ativo!',
                        type: 'command',
                        severity: 'info',
                        vehicleName: 'GKD Mobility'
                      });
                    }}
                    className="flex items-center justify-center gap-1 py-2 bg-emerald-50 text-emerald-700 rounded-xl text-[10px] font-black hover:bg-emerald-100 transition-all border border-emerald-100"
                    title="Dispara notificação push nativa imediatamente"
                  >
                    <span>⚡</span> Agora
                  </button>
                  <button
                    onClick={() => {
                      const targetTime = new Date(Date.now() + 10000);
                      addNotification({
                        title: '⏰ Alarme Agendado (10s)',
                        message: 'Alerta com horário exato agendado via Android AlarmManager! Feche o app para testar.',
                        type: 'command',
                        severity: 'info',
                        vehicleName: 'GKD Mobility'
                      }, targetTime);
                      showToast('⏰ Notificação agendada para daqui a 10s! Pode fechar o app para testar.');
                    }}
                    className="flex items-center justify-center gap-1 py-2 bg-indigo-50 text-indigo-700 rounded-xl text-[10px] font-black hover:bg-indigo-100 transition-all border border-indigo-100"
                    title="Agenda notificação nativa controlada pelo Android (funciona com app fechado)"
                  >
                    <span>⏰</span> Agendar (10s)
                  </button>
                  <button
                    onClick={() => {
                      unlockAudio();
                      if (isAlarmTesting || isAlarmPlaying()) {
                        stopAlarmSound();
                        setIsAlarmTesting(false);
                      } else {
                        playAlarmSound('siren', 8000);
                        setIsAlarmTesting(true);
                      }
                    }}
                    className={`flex items-center justify-center gap-1 py-2 rounded-xl text-[10px] font-black transition-all border ${
                      isAlarmTesting || isAlarmPlaying()
                        ? 'bg-red-600 border-red-700 text-white animate-pulse'
                        : 'bg-red-50 border-red-100 text-red-700 hover:bg-red-100'
                    }`}
                  >
                    <span>{isAlarmTesting || isAlarmPlaying() ? '🔇' : '🔊'}</span>
                    {isAlarmTesting || isAlarmPlaying() ? 'Parar' : 'Sirene'}
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    onClick={requestBatteryOptimizationExemption}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 bg-amber-50/90 text-amber-900 rounded-xl text-[10px] font-black hover:bg-amber-100 transition-all border border-amber-200"
                    title="Garante que o Android não congele notificações quando o aplicativo for fechado"
                  >
                    <span>🔋</span> Sem Restrições de Bateria
                  </button>
                  <button
                    onClick={() => setShowBatteryOptimizationModal(true)}
                    className="px-3 py-2 bg-blue-50 text-blue-700 rounded-xl text-[10px] font-black hover:bg-blue-100 transition-all border border-blue-200"
                    title="Ver instruções passo a passo para receber alertas com app fechado"
                  >
                    <span>ℹ️</span> Guia
                  </button>
                </div>
              </div>

              {/* Notification List */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                {notifications
                  .filter(n => {
                    if (notificationFilter === 'unread') return !n.read;
                    if (notificationFilter === 'critical') return n.severity === 'critical';
                    return true;
                  })
                  .map(n => (
                    <div
                      key={n.id}
                      onClick={() => {
                        if (!n.read) {
                          setNotifications(prev => prev.map(item => item.id === n.id ? { ...item, read: true } : item));
                        }
                      }}
                      className={`group relative overflow-hidden transition-all active:scale-[0.98] cursor-pointer ${
                        !n.read ? 'ring-1 ring-blue-400/30' : ''
                      }`}
                    >
                      {/* One UI 6.0 Style Notification Card */}
                      <div className={`flex items-center gap-3.5 p-3.5 rounded-[22px] backdrop-blur-xl border shadow-sm ${
                        !n.read ? 'bg-white/95 border-blue-100' : 'bg-gray-50/80 border-gray-100'
                      }`}>
                        
                        {/* App Icon */}
                        <div className="w-12 h-12 shrink-0 rounded-[14px] overflow-hidden shadow-sm border border-blue-100 bg-blue-50 flex items-center justify-center text-blue-600">
                          <Bell className="w-6 h-6" />
                        </div>

                        {/* Content Area */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2 mb-0.5">
                            <h4 className="font-bold text-[13px] text-gray-900 truncate">
                              {n.title || 'Rastreador'}
                            </h4>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="text-[10px] font-medium text-gray-500">{n.timestamp}</span>
                              <svg className="w-3 h-3 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 9l-7 7-7-7" />
                              </svg>
                            </div>
                          </div>
                          
                          <p className="text-[12px] text-gray-600 leading-[1.3] line-clamp-2">
                            {n.vehicleName && <span className="font-bold text-gray-700">🚗 {n.vehicleName}: </span>}
                            {n.message}
                          </p>
                        </div>

                        {/* Status/Actions (Subtle Overlay on Hover or expansion) */}
                        <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                           <button
                             onClick={(e) => { e.stopPropagation(); handleDeleteNotification(n.id); }}
                             className="p-1.5 bg-gray-200/50 hover:bg-red-100 text-gray-500 hover:text-red-600 rounded-full transition-colors"
                           >
                             <Trash2 className="w-3 h-3" />
                           </button>
                        </div>
                      </div>

                      {/* Map Quick Action - Now a subtle pill below if expanded or just visible */}
                      {n.vehicleName && (
                        <div className="flex justify-end px-4 mt-[-10px] pb-1 relative z-10">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              const matched = vehicles.find((v: any) => v.name === n.vehicleName || v.id === n.vehicleId);
                              if (matched) {
                                setSelectedVehicle(matched);
                                setActiveModule('rastreamento');
                                setShowNotificationDrawer(false);
                                showToast(`📍 Centrando no mapa: ${matched.name}`);
                              }
                            }}
                            className="bg-white/90 backdrop-blur shadow-sm border border-gray-100 px-3 py-1 rounded-full text-[10px] font-black text-blue-600 hover:bg-blue-600 hover:text-white transition-all flex items-center gap-1"
                          >
                            📍 Ver no Mapa
                          </button>
                        </div>
                      )}
                    </div>
                  ))}

                {notifications.length === 0 && (
                  <div className="text-center py-12 px-4">
                    <div className="w-14 h-14 bg-blue-50 text-blue-600 rounded-full flex items-center justify-center mx-auto mb-3">
                      <Bell className="w-7 h-7 opacity-75" />
                    </div>
                    <p className="text-sm font-bold text-gray-800">Nenhuma notificação no momento</p>
                    <p className="text-xs text-gray-500 mt-1 max-w-xs mx-auto mb-4">
                      Alertas de partida, ignição, velocidade, corte de bateria e cercas virtuais aparecerão aqui em tempo real.
                    </p>
                    <button
                      onClick={() => {
                        addNotification({
                          title: '🧪 Notificação de Teste',
                          message: 'O sistema de notificações em tempo real com alerta sonoro e push está 100% ativo!',
                          type: 'command',
                          severity: 'info',
                          vehicleName: 'GKD Mobility'
                        });
                      }}
                      className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs px-3.5 py-2 rounded-xl shadow-sm transition-all cursor-pointer"
                    >
                      <Bell className="w-3.5 h-3.5" />
                      Enviar Notificação de Teste
                    </button>
                  </div>
                )}
              </div>

              <div className="p-4 bg-white border-t border-gray-100 shrink-0">
                <button
                  onClick={() => setShowNotificationDrawer(false)}
                  className="w-full py-3 bg-blue-600 text-white hover:bg-blue-700 rounded-[20px] text-[13px] font-black transition-all shadow-lg shadow-blue-100 active:scale-[0.98]"
                >
                  Fechar Central de Alertas
                </button>
              </div>

            </div>
          </div>
        )}

        {!isPublicSingleView && photoViewerUrl && (
          <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[1020] backdrop-blur-md p-4 animate-fade-in" onClick={() => setPhotoViewerUrl(null)}>
            <div className="bg-white p-4 rounded-2xl shadow-2xl max-w-lg w-full relative overflow-hidden" onClick={e => e.stopPropagation()}>
              <div className="flex justify-between items-center mb-3">
                <h3 className="text-base font-bold text-gray-800 flex items-center gap-2">
                  <span>📷</span> Foto / Avatar do Ícone
                </h3>
                <button 
                  onClick={() => setPhotoViewerUrl(null)}
                  className="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold flex items-center justify-center transition-colors"
                >
                  ✕
                </button>
              </div>
              <div className="w-full h-80 bg-gray-900 rounded-xl overflow-hidden flex items-center justify-center shadow-inner">
                <img referrerPolicy="no-referrer" src={photoViewerUrl} alt="Foto ampliada" className="max-h-full max-w-full object-contain" />
              </div>
              <div className="mt-4 flex justify-end">
                <button 
                  onClick={() => setPhotoViewerUrl(null)}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg text-xs font-bold hover:bg-blue-700 transition-colors"
                >
                  Fechar
                </button>
              </div>
            </div>
          </div>
        )}

        {!isPublicSingleView && showBatteryOptimizationModal && (
          <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-[1030] backdrop-blur-sm p-4 animate-fade-in" onClick={() => setShowBatteryOptimizationModal(false)}>
            <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full relative overflow-hidden border border-slate-200 p-6 space-y-4 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
              <div className="flex justify-between items-start">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-amber-500/10 text-amber-600 flex items-center justify-center font-bold text-xl">
                    ⚡
                  </div>
                  <div>
                    <h3 className="text-base font-black text-gray-900">
                      Notificações com App Fechado
                    </h3>
                    <p className="text-xs text-gray-500 font-medium">
                      Guia para receber alertas sem atrasos no Android
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setShowBatteryOptimizationModal(false)}
                  className="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-600 flex items-center justify-center font-bold transition-all"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-3 text-xs text-gray-700">
                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 space-y-2">
                  <div className="flex items-center gap-2 font-bold text-amber-900 text-xs">
                    <span>1️⃣</span>
                    <span>Desativar Otimização de Bateria (Essencial)</span>
                  </div>
                  <p className="text-amber-800 leading-relaxed text-[11px]">
                    O Android suspende automaticamente aplicativos fechados para poupar bateria. Marque <strong>"Sem Restrições"</strong> para que os alertas de ignição, cerca e velocidade cheguem instantaneamente.
                  </p>
                  <button
                    onClick={requestBatteryOptimizationExemption}
                    className="w-full mt-1.5 py-2.5 px-3 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-black text-xs shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <span>🔓</span> Abrir Configurações de Bateria
                  </button>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-1.5">
                  <div className="flex items-center gap-2 font-bold text-slate-900 text-xs">
                    <span>2️⃣</span>
                    <span>Início Automático / Segundo Plano</span>
                  </div>
                  <p className="text-slate-600 leading-relaxed text-[11px]">
                    Em aparelhos <strong>Xiaomi, Samsung, Motorola e Realme</strong>, vá em <em>Configurações &gt; Aplicativos &gt; Rastreador</em> e ative a opção <strong>"Início Automático"</strong> e <strong>"Permitir atividade em segundo plano"</strong>.
                  </p>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-1.5">
                  <div className="flex items-center gap-2 font-bold text-slate-900 text-xs">
                    <span>3️⃣</span>
                    <span>Bloquear no Menu de Recentes (Cadeado)</span>
                  </div>
                  <p className="text-slate-600 leading-relaxed text-[11px]">
                    Abra a lista de aplicativos recentes (multitarefa), mantenha o dedo pressionado sobre o app do Rastreador e toque no <strong>ícone de Cadeado 🔒</strong> para evitar que o Android feche o processo.
                  </p>
                </div>
              </div>

              <div className="pt-2 flex items-center gap-2">
                <button
                  onClick={() => {
                    const targetTime = new Date(Date.now() + 10000);
                    addNotification({
                      title: '⏰ Teste de Alerta Exato (10s)',
                      message: 'Alarme nativo disparado com sucesso mesmo com o app em segundo plano!',
                      type: 'command',
                      severity: 'info',
                      vehicleName: 'GKD Mobility'
                    }, targetTime);
                    showToast('⏰ Notificação agendada para daqui a 10 segundos! Feche o app para testar.');
                    setShowBatteryOptimizationModal(false);
                  }}
                  className="flex-1 py-3 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-2xl text-xs font-black transition-all text-center"
                >
                  ⏰ Agendar Teste (10s)
                </button>
                <button
                  onClick={() => setShowBatteryOptimizationModal(false)}
                  className="flex-1 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-xs font-black shadow-md shadow-blue-200 transition-all text-center"
                >
                  Entendi
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Pre-Alert Reason Selector Modal (Select Roubo, Furto, or Perda first) */}
        {!isPublicSingleView && emergencySelector && emergencySelector.show && (
          <div
            className="fixed inset-0 bg-slate-950/80 flex items-center justify-center z-[9999] backdrop-blur-md p-4 animate-fade-in select-none"
            onClick={() => setEmergencySelector(null)}
          >
            <div
              className="bg-white rounded-3xl shadow-2xl max-w-sm w-full relative overflow-hidden border-2 border-red-500 p-5 text-center space-y-4"
              onClick={e => e.stopPropagation()}
            >
              <div className="flex flex-col items-center justify-center">
                <span className="text-4xl mb-1 animate-bounce">🚨</span>
                <h3 className="text-base font-black text-slate-900 uppercase tracking-wide">
                  SELECIONE A OCORRÊNCIA
                </h3>
                <p className="text-xs text-slate-600 font-medium mt-1">
                  Escolha o motivo antes de acionar o alerta e o alarme sonoro em volume máximo:
                </p>
              </div>

              <div className="flex flex-col gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const devName = emergencySelector.deviceName || 'Celular / Rastreador GPS';
                    const phone = emergencySelector.phoneNumber;
                    setEmergencySelector(null);
                    const vToUpdate = vehiclesRef.current.find(v => v.phoneNumber === phone || (v.name && v.name === devName));
                    if (vToUpdate) {
                      handleUpdateVehicle({ ...vToUpdate, status: 'Alarm' });
                    }
                    addNotification({
                      title: '🚨 Alerta Enviado: ROUBO',
                      message: `Alerta de ROUBO enviado para ${devName}.`,
                      type: 'command', severity: 'critical', vehicleName: devName
                    });
                    showToast(`🚨 Alerta de ROUBO enviado para ${devName}!`);
                  }}
                  className="w-full py-3 px-4 rounded-2xl bg-red-600 hover:bg-red-700 active:scale-98 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-md transition-all cursor-pointer"
                >
                  <span>🔴</span> ROUBO (CELULAR ROUBADO)
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const devName = emergencySelector.deviceName || 'Celular / Rastreador GPS';
                    const phone = emergencySelector.phoneNumber;
                    setEmergencySelector(null);
                    const vToUpdate = vehiclesRef.current.find(v => v.phoneNumber === phone || (v.name && v.name === devName));
                    if (vToUpdate) {
                      handleUpdateVehicle({ ...vToUpdate, status: 'Alarm' });
                    }
                    addNotification({
                      title: '🚨 Alerta Enviado: FURTO',
                      message: `Alerta de FURTO enviado para ${devName}.`,
                      type: 'command', severity: 'critical', vehicleName: devName
                    });
                    showToast(`🚨 Alerta de FURTO enviado para ${devName}!`);
                  }}
                  className="w-full py-3 px-4 rounded-2xl bg-orange-600 hover:bg-orange-700 active:scale-98 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-md transition-all cursor-pointer"
                >
                  <span>🟠</span> FURTO (CELULAR FURTADO)
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const devName = emergencySelector.deviceName || 'Celular / Rastreador GPS';
                    const phone = emergencySelector.phoneNumber;
                    setEmergencySelector(null);
                    const vToUpdate = vehiclesRef.current.find(v => v.phoneNumber === phone || (v.name && v.name === devName));
                    if (vToUpdate) {
                      handleUpdateVehicle({ ...vToUpdate, status: 'Alarm' });
                    }
                    addNotification({
                      title: '🚨 Alerta Enviado: PERDA',
                      message: `Alerta de PERDA enviado para ${devName}.`,
                      type: 'command', severity: 'critical', vehicleName: devName
                    });
                    showToast(`🚨 Alerta de PERDA enviado para ${devName}!`);
                  }}
                  className="w-full py-3 px-4 rounded-2xl bg-amber-500 hover:bg-amber-600 active:scale-98 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-md transition-all cursor-pointer"
                >
                  <span>🟡</span> PERDA (CELULAR PERDIDO)
                </button>
              </div>

              <div className="pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEmergencySelector(null)}
                  className="w-full py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal de Envio Duplo Garantido (Rede GPRS + SMS / WhatsApp) */}
        {!isPublicSingleView && dualDispatchData && dualDispatchData.isOpen && (
          <div
            className="fixed inset-0 bg-slate-950/80 flex items-center justify-center z-[9999] backdrop-blur-md p-4 animate-fade-in select-none"
            onClick={() => setDualDispatchData(null)}
          >
            <div
              className="bg-white rounded-3xl shadow-2xl max-w-md w-full relative overflow-hidden border border-gray-100 p-6 space-y-4"
              onClick={e => e.stopPropagation()}
            >
              <div className="text-center space-y-2">
                <div className="w-12 h-12 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center mx-auto text-xl font-bold animate-bounce">
                  ⚡
                </div>
                <h3 className="text-lg font-black text-slate-900 uppercase tracking-wide">
                  Garantia de Envio do Comando
                </h3>
                <p className="text-xs text-slate-600 font-medium leading-relaxed">
                  O comando <strong className="text-blue-600 font-bold">[{dualDispatchData.commandName}]</strong> foi disparado via <strong className="font-bold">GPRS/Internet</strong> para <strong className="font-bold">{dualDispatchData.vehicleName}</strong>.
                </p>

                {/* Status GPRS detalhado */}
                <div className={`text-xs p-3 rounded-2xl border text-left font-sans flex items-start gap-2.5 ${
                  dualDispatchData.flespiQueued !== false
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}>
                  <span className="text-base mt-0.5">{dualDispatchData.flespiQueued !== false ? '🛰️' : '⚠️'}</span>
                  <div className="space-y-1 flex-1">
                    <div className="font-bold text-[11px] uppercase tracking-wider">
                      Status da Transmissão GPRS:
                    </div>
                    <div className="text-[11px] leading-tight">
                      {dualDispatchData.flespiStatus || 'Enviado para a fila do rastreador (protocolo Coban / 109 / J / stop).'}
                    </div>
                  </div>
                </div>

                <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 p-3 rounded-2xl leading-tight text-left">
                  <span className="font-bold block text-slate-800 mb-1">💡 Dica de Contingência:</span>
                  Se o chip do rastreador estiver sem pacote de dados de internet (GPRS) ou o aparelho estiver em repouso profundo, envie também por <strong>WhatsApp</strong> ou <strong>SMS</strong> para corte imediato pela rede GSM:
                </p>
              </div>

              {/* Dynamic Number Input Field if empty or if user wants to change */}
              <div className="space-y-1 bg-gray-50 p-3 rounded-2xl border border-gray-100">
                <label className="block text-[10px] font-bold text-gray-500 uppercase">Número do Chip (Rastreador / Celular)</label>
                <input
                  type="text"
                  placeholder="Ex: +55 (11) 99999-9999"
                  value={dualDispatchData.phoneNumber}
                  onChange={(e) => setDualDispatchData({
                    ...dualDispatchData,
                    phoneNumber: e.target.value
                  })}
                  className="w-full text-xs font-bold font-mono bg-white border border-gray-200 rounded-lg p-2 outline-none focus:border-blue-500"
                />
                <div className="flex justify-between items-center text-[10px] text-gray-400 font-mono mt-1 px-1">
                  <span>Comando a Enviar:</span>
                  <span className="bg-gray-200 text-gray-700 font-extrabold px-1.5 py-0.5 rounded text-[9px] uppercase">{dualDispatchData.smsCommand}</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const phone = (dualDispatchData.phoneNumber || '').replace(/[^0-9]/g, '');
                    if (!phone) {
                      showToast('⚠️ Informe o número de telefone do chip do rastreador.');
                      return;
                    }
                    const waUri = `https://wa.me/${phone}?text=${encodeURIComponent(dualDispatchData.smsCommand)}`;
                    window.open(waUri, '_blank');
                    showToast(`💬 WhatsApp aberto com comando [${dualDispatchData.smsCommand}] para ${phone}`);
                    setDualDispatchData(null);
                  }}
                  className="py-3 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-md transition-all cursor-pointer border border-emerald-500"
                >
                  <span className="text-lg">💬</span>
                  <span>Via WhatsApp</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const phone = (dualDispatchData.phoneNumber || '').replace(/[^0-9]/g, '');
                    if (!phone) {
                      showToast('⚠️ Informe o número de telefone do chip do rastreador.');
                      return;
                    }
                    const smsUri = `sms:${phone}?body=${encodeURIComponent(dualDispatchData.smsCommand)}`;
                    window.open(smsUri, '_self');
                    showToast(`📱 SMS disparado com comando [${dualDispatchData.smsCommand}] para ${phone}`);
                    setDualDispatchData(null);
                  }}
                  className="py-3 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-md transition-all cursor-pointer border border-blue-500"
                >
                  <span className="text-lg">📱</span>
                  <span>Via SMS</span>
                </button>
              </div>

              <div className="pt-2 border-t border-slate-100 flex gap-2">
                {dualDispatchData.deviceId && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const qRes = await fetch(`https://flespi.io/gw/devices/${dualDispatchData.deviceId}/commands-queue/all`, {
                          headers: { 'Authorization': `FlespiToken ${FLESPI_TOKEN}` }
                        });
                        const qData = await qRes.json();
                        const count = qData?.result?.length || 0;
                        if (count === 0) {
                          showToast('✅ O rastreador já recebeu e executou todos os comandos da fila GPRS!');
                        } else {
                          showToast(`⏳ ${count} comando(s) ainda aguardando transmissão ao rastreador.`);
                        }
                      } catch {
                        showToast('📡 Verificando conexão do aparelho...');
                      }
                    }}
                    className="flex-1 py-2.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition-colors cursor-pointer text-center"
                  >
                    🔄 Verificar Entrega
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDualDispatchData(null)}
                  className="flex-1 py-2.5 px-4 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs transition-colors cursor-pointer text-center"
                >
                  Fechar
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal Interativo de Confirmação & Descrição de Comando */}
        {!isPublicSingleView && actionConfirm && actionConfirm.isOpen && (
          <div
            className="fixed inset-0 bg-slate-950/80 flex items-center justify-center z-[10000] backdrop-blur-md p-4 animate-fade-in select-none"
            onClick={() => setActionConfirm(null)}
          >
            <div
              className="bg-white rounded-3xl shadow-2xl max-w-lg w-full relative overflow-hidden border border-gray-100 p-5 sm:p-6 space-y-4"
              onClick={e => e.stopPropagation()}
            >
              {/* Header */}
              <div className="flex items-start justify-between gap-3 border-b border-gray-100 pb-3">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center text-2xl shadow-inner shrink-0">
                    {actionConfirm.icon}
                  </div>
                  <div>
                    <span className={`text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full border ${actionConfirm.badgeColor}`}>
                      {actionConfirm.badge}
                    </span>
                    <h3 className="text-base sm:text-lg font-black text-slate-900 leading-tight mt-1">
                      {actionConfirm.title}
                    </h3>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActionConfirm(null)}
                  className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-xl transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Target Vehicle pill */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between text-xs">
                <div>
                  <span className="text-slate-500 text-[10px] block font-semibold uppercase">Veículo Alvo</span>
                  <strong className="text-slate-800 text-sm font-bold">{actionConfirm.vehicle.name || 'Sem Nome'}</strong>
                </div>
                <div className="text-right">
                  <span className="text-slate-500 text-[10px] block font-semibold uppercase">Placa / Status</span>
                  <span className="font-mono font-bold text-slate-700 bg-white px-2 py-0.5 rounded border border-slate-200">
                    {actionConfirm.vehicle.licensePlate || 'Sem Placa'}
                  </span>
                </div>
              </div>

              {/* Description Block */}
              <div className="space-y-2.5 text-xs">
                <div className="bg-blue-50/80 border border-blue-200 rounded-xl p-3.5 space-y-1">
                  <span className="font-bold text-blue-900 flex items-center gap-1.5 uppercase text-[10px] tracking-wide">
                    ℹ️ O que este botão faz:
                  </span>
                  <p className="text-blue-950 font-medium leading-relaxed">
                    {actionConfirm.description}
                  </p>
                </div>

                <div className="bg-gray-50 border border-gray-200 rounded-xl p-3.5 space-y-1">
                  <span className="font-bold text-gray-800 flex items-center gap-1.5 uppercase text-[10px] tracking-wide">
                    ⚙️ Como funciona no veículo:
                  </span>
                  <p className="text-gray-700 leading-relaxed">
                    {actionConfirm.howItWorks}
                  </p>
                </div>

                {actionConfirm.warningNote && (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-amber-900 leading-relaxed font-medium">
                    {actionConfirm.warningNote}
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="pt-2 space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    const onConf = actionConfirm.onConfirm;
                    setActionConfirm(null);
                    onConf();
                  }}
                  className={`w-full py-3.5 px-4 rounded-xl font-black text-sm flex items-center justify-center gap-2 shadow-lg transition-all active:scale-98 cursor-pointer ${actionConfirm.confirmColor}`}
                >
                  <span>{actionConfirm.icon}</span>
                  <span>{actionConfirm.confirmLabel}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActionConfirm(null)}
                  className="w-full py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition-colors cursor-pointer text-center"
                >
                  Cancelar / Voltar
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal de Compartilhamento de Rastreio ao Vivo (WhatsApp / SMS) */}
        {sharingVehicle && (
          <ShareTrackingModal
            vehicle={sharingVehicle}
            onClose={() => setSharingVehicle(null)}
            showToast={showToast}
          />
        )}

        {/* Modal do Link para Navegador do Carro / Multimídia */}
        {showCarBrowserModal && (
          <CarBrowserLinkModal
            isOpen={showCarBrowserModal}
            onClose={() => setShowCarBrowserModal(false)}
            vehicles={allVehicles}
            showToast={showToast}
          />
        )}

        {/* Modal de Legenda de Status dos Veículos */}
        <VehicleStatusLegendModal
          isOpen={showLegendModal}
          onClose={() => setShowLegendModal(false)}
          vehicles={vehicles}
        />

      </div>
  );
}
