import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import { Vehicle, Driver, RoutePoint } from '../types';
import { 
  User, Award, AlertTriangle, ShieldCheck, Phone, FileText, 
  Plus, Trash2, Edit3, Star, Zap, Gauge, Search,
  CheckCircle2, Car, Sparkles, Sliders, BatteryCharging, X, RefreshCw, Loader2
} from 'lucide-react';
import { collection, doc } from 'firebase/firestore';
import { safeOnSnapshot, safeSetDoc, safeDeleteDoc } from '../utils/firestoreWrapper';
import { db, cleanFirestoreData, isFirestoreEnabled, googleProvider, signInWithPopup, auth } from '../lib/firebase';
import { fetchGoogleContacts, GoogleContact } from '../utils/googleContacts';
import {
  analyzeRouteTelemetry,
  resolveRoadSpeedLimitsForPoints,
  getVehicleHistoryMetricsCache,
  saveVehicleHistoryMetricsCache,
} from '../utils/telemetryAnalysis';

interface Driver30DayMetrics {
  distanceKm: number;
  movingTimeMs: number;
  idleTimeMs: number;
  harshBrakingCount: number;
  sharpTurnsCount: number;
  harshAccelCount: number;
  overspeedCount: number;
  unverifiedHighSpeedCount: number;
  ecoScore: number | null;
  pointsCount: number;
  periodLabel: string;
  isPartialPeriod?: boolean;
  roadSpeedVerified?: boolean;
  source?: 'history_30d' | 'history_7d' | 'historico_cache';
  updatedAt: number;
}

const METRICS_CACHE_KEY = 'gkd_driver_30d_metrics_v3';
const METRICS_CACHE_TTL_MS = 15 * 60 * 1000; // 15 min

interface MotoristasModuleProps {
  vehicles: Vehicle[];
  fetchFlespiHistory?: (imei: string, fromTimestamp: number, toTimestamp: number, deepScan?: boolean) => Promise<RoutePoint[] | null>;
  onUpdateVehicle?: (updated: Vehicle) => void;
  onBackToMap?: () => void;
  showToast?: (msg: string) => void;
}

const DRIVERS_STORAGE_KEY = 'gkd_drivers_cache_v1';

export default function MotoristasModule({
  vehicles,
  fetchFlespiHistory,
  onUpdateVehicle,
  onBackToMap,
  showToast
}: MotoristasModuleProps) {
  void onBackToMap;
  void onUpdateVehicle;
  const [drivers, setDrivers] = useState<Driver[]>(() => {
    try {
      const raw = localStorage.getItem(DRIVERS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          // Filter out any mock/placeholder drivers
          return parsed.filter((d: any) => {
            const nameLower = (d.name || '').toLowerCase();
            const isMock = d.id === 'driver-1' || 
              d.id === 'driver-2' || 
              nameLower.includes('carlos eduardo') || 
              nameLower.includes('roberto alencar') ||
              nameLower.includes('william');
            return !isMock;
          });
        }
      }
    } catch {}
    return [];
  });

  const [searchTerm, setSearchTerm] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingDriver, setEditingDriver] = useState<Driver | null>(null);
  const [isFetchingGoogle, setIsFetchingGoogle] = useState(false);
  const [googleContacts, setGoogleContacts] = useState<GoogleContact[]>([]);
  const [showGooglePicker, setShowGooglePicker] = useState(false);
  const [googleSearch, setGoogleSearch] = useState('');

  // Form State
  const [formData, setFormData] = useState<{
    name: string;
    cpf: string;
    cnhNumber: string;
    cnhCategory: 'A' | 'B' | 'AB' | 'C' | 'D' | 'E';
    cnhDueDate: string;
    phoneNumber: string;
    assignedVehicleId: string;
    photoUrl: string;
    startDate: string;
  }>({
    name: '',
    cpf: '',
    cnhNumber: '',
    cnhCategory: 'B',
    cnhDueDate: '',
    phoneNumber: '',
    assignedVehicleId: vehicles[0]?.id || '',
    photoUrl: '',
    startDate: new Date().toISOString().split('T')[0]
  });

  const [metricsByDriver, setMetricsByDriver] = useState<Record<string, Driver30DayMetrics>>(() => {
    try {
      const raw = localStorage.getItem(METRICS_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {}
    return {};
  });
  const [isSyncingMetrics, setIsSyncingMetrics] = useState(false);
  const [syncStatusByDriver, setSyncStatusByDriver] = useState<Record<string, string>>({});
  const metricsRef = useRef<Record<string, Driver30DayMetrics>>(metricsByDriver);

  useEffect(() => {
    metricsRef.current = metricsByDriver;
    try {
      localStorage.setItem(METRICS_CACHE_KEY, JSON.stringify(metricsByDriver));
    } catch {}
  }, [metricsByDriver]);

  const driversMigratedRef = useRef(false);

  useEffect(() => {
    try {
      localStorage.setItem(DRIVERS_STORAGE_KEY, JSON.stringify(drivers));
    } catch {}
  }, [drivers]);

  // Firestore real-time sync (active only on native APK; preview stays 100% offline)
  useEffect(() => {
    if (!isFirestoreEnabled) return;
    const unsubscribe = safeOnSnapshot(
      collection(db, 'drivers'),
      (snapshot) => {
        const cloudList: Driver[] = snapshot.docs
          .map((docSnap: any) => ({ id: docSnap.id, ...docSnap.data() } as Driver))
          .filter((d: Driver) => {
            const nameLower = (d.name || '').toLowerCase();
            return !(
              d.id === 'driver-1' ||
              d.id === 'driver-2' ||
              nameLower.includes('carlos eduardo') ||
              nameLower.includes('roberto alencar') ||
              nameLower.includes('william')
            );
          });

        if (cloudList.length > 0) {
          driversMigratedRef.current = true;
          setDrivers(cloudList);
        } else if (!driversMigratedRef.current) {
          driversMigratedRef.current = true;
          // Migrate any existing real local drivers to Firestore once
          try {
            const raw = localStorage.getItem(DRIVERS_STORAGE_KEY);
            if (raw) {
              const localList = JSON.parse(raw);
              if (Array.isArray(localList) && localList.length > 0) {
                localList.forEach((d: Driver) => {
                  if (d && d.id && d.name) {
                    safeSetDoc(doc(db, 'drivers', d.id), cleanFirestoreData(d), { merge: true }).catch(() => {});
                  }
                });
              }
            }
          } catch {}
        }
      },
      (error) => {
        console.warn('Drivers Firestore sync warning:', error);
      }
    );
    return () => unsubscribe();
  }, []);

  // Hidrata imediatamente com qualquer relatório real já gerado no módulo Histórico
  useEffect(() => {
    if (drivers.length === 0 || vehicles.length === 0) return;
    setMetricsByDriver(prev => {
      let changed = false;
      const next = { ...prev };
      for (const driver of drivers) {
        const assignedVeh = vehicles.find(v => v.id === driver.assignedVehicleId);
        if (!assignedVeh) continue;
        const cachedHist = getVehicleHistoryMetricsCache(assignedVeh.id, assignedVeh.trackerNumber);
        if (!cachedHist) continue;
        const current = next[driver.id];
        if (!current || (current.ecoScore === null && cachedHist.ecoScore !== null) || cachedHist.updatedAt > current.updatedAt) {
          next[driver.id] = {
            distanceKm: cachedHist.distanceKm,
            movingTimeMs: cachedHist.movingTimeMs,
            idleTimeMs: cachedHist.idleTimeMs,
            harshBrakingCount: cachedHist.harshBrakingCount,
            sharpTurnsCount: cachedHist.sharpTurnsCount,
            harshAccelCount: cachedHist.harshAccelCount,
            overspeedCount: cachedHist.overspeedCount,
            unverifiedHighSpeedCount: cachedHist.unverifiedHighSpeedCount,
            ecoScore: cachedHist.ecoScore,
            pointsCount: cachedHist.pointsCount,
            periodLabel: cachedHist.periodLabel,
            isPartialPeriod: cachedHist.isPartialPeriod,
            roadSpeedVerified: cachedHist.roadSpeedVerified,
            source: 'historico_cache',
            updatedAt: cachedHist.updatedAt,
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [drivers, vehicles]);

  const syncDrivers30DayTelemetry = useCallback(async (forceRefresh = false) => {
    if (!fetchFlespiHistory) return;
    if (drivers.length === 0) return;

    setIsSyncingMetrics(true);
    const nowMs = Date.now();
    const toTs = Math.floor(nowMs / 1000);
    // Mesmo critério do botão "Últimos 30 dias" do Histórico: início às 00:00 de (hoje - 29 dias)
    const startCal = new Date(nowMs);
    startCal.setHours(0, 0, 0, 0);
    startCal.setDate(startCal.getDate() - 29);
    const thirtyDaysAgoMs = startCal.getTime();
    const sevenDaysAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;
    let updatedCount = 0;

    const formatBr = (ms: number) => {
      const d = new Date(ms);
      return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
    };

    try {
      for (const driver of drivers) {
        const assignedVeh = vehicles.find(v => v.id === driver.assignedVehicleId);
        if (!assignedVeh || !assignedVeh.trackerNumber) {
          setSyncStatusByDriver(prev => ({ ...prev, [driver.id]: 'Sem rastreador/IMEI vinculado' }));
          continue;
        }

        const existing = metricsRef.current[driver.id];
        if (!forceRefresh && existing && existing.pointsCount > 0 && nowMs - existing.updatedAt < METRICS_CACHE_TTL_MS) {
          continue;
        }

        // Respeita a data de início do motorista caso tenha entrado nos últimos 30 dias
        let fromMs = thirtyDaysAgoMs;
        if (driver.startDate) {
          const [sy, sm, sd] = driver.startDate.split('-').map(Number);
          if (sy && sm && sd) {
            const startMs = new Date(sy, sm - 1, sd, 0, 0, 0, 0).getTime();
            if (!isNaN(startMs) && startMs > fromMs && startMs < nowMs) {
              fromMs = startMs;
            }
          }
        }

        setSyncStatusByDriver(prev => ({ ...prev, [driver.id]: 'Buscando histórico de 30 dias...' }));
        let usedSource: 'history_30d' | 'history_7d' = 'history_30d';
        let isPartialPeriod = false;
        let usedFromMs = fromMs;

        let points = await fetchFlespiHistory(
          assignedVeh.trackerNumber,
          Math.floor(fromMs / 1000),
          toTs,
          false
        );

        // Se o pacote de 30 dias falhar (timeout/limite Flespi), tenta automaticamente os últimos 7 dias reais
        if (points === null && fromMs < sevenDaysAgoMs) {
          setSyncStatusByDriver(prev => ({ ...prev, [driver.id]: '30d lento — buscando últimos 7 dias...' }));
          usedFromMs = sevenDaysAgoMs;
          usedSource = 'history_7d';
          isPartialPeriod = true;
          points = await fetchFlespiHistory(
            assignedVeh.trackerNumber,
            Math.floor(sevenDaysAgoMs / 1000),
            toTs,
            false
          );
        }

        const periodLabel = `${formatBr(usedFromMs)} a ${formatBr(nowMs)}`;

        if (points === null) {
          // Mantém cache existente (ex.: último relatório do Histórico), mas informa falha
          setSyncStatusByDriver(prev => ({
            ...prev,
            [driver.id]: 'Limite Flespi / sem resposta — usando dados atuais',
          }));
          continue;
        }

        if (points.length === 0) {
          setSyncStatusByDriver(prev => ({
            ...prev,
            [driver.id]: 'Sem posições GPS no período — exibindo dados atuais',
          }));
          if (!existing || existing.pointsCount === 0) {
            setMetricsByDriver(prev => ({
              ...prev,
              [driver.id]: {
                distanceKm: 0,
                movingTimeMs: 0,
                idleTimeMs: 0,
                harshBrakingCount: 0,
                sharpTurnsCount: 0,
                harshAccelCount: 0,
                overspeedCount: 0,
                unverifiedHighSpeedCount: 0,
                ecoScore: null,
                pointsCount: 0,
                periodLabel,
                updatedAt: nowMs,
              },
            }));
          }
          continue;
        }

        // FASE 1: Exibe imediatamente as métricas reais calculadas sem esperar o OpenStreetMap
        const baseAnalysis = analyzeRouteTelemetry({
          vehicle: assignedVeh,
          points,
          fromTsMs: usedFromMs,
          toTsMs: nowMs,
          deepScanMode: false,
        });

        const baseMetric: Driver30DayMetrics = {
          distanceKm: baseAnalysis.distanceKm,
          movingTimeMs: baseAnalysis.movingTimeMs,
          idleTimeMs: baseAnalysis.idleTimeMs,
          harshBrakingCount: baseAnalysis.harshBrakingCount,
          sharpTurnsCount: baseAnalysis.sharpTurnsCount,
          harshAccelCount: baseAnalysis.harshAccelCount,
          overspeedCount: baseAnalysis.overspeedCount,
          unverifiedHighSpeedCount: baseAnalysis.unverifiedHighSpeedCount,
          ecoScore: baseAnalysis.ecoScore,
          pointsCount: points.length,
          periodLabel,
          isPartialPeriod,
          roadSpeedVerified: false,
          source: usedSource,
          updatedAt: nowMs,
        };

        setMetricsByDriver(prev => ({ ...prev, [driver.id]: baseMetric }));
        setSyncStatusByDriver(prev => ({ ...prev, [driver.id]: 'Validando limites reais das vias...' }));
        updatedCount++;

        // FASE 2: Enriquece com limites reais das vias via OpenStreetMap (rápido e limitado)
        const isSmartRoadMode = assignedVeh.settings?.smartSpeedMode !== false;
        const roadSpeedMap = isSmartRoadMode
          ? await resolveRoadSpeedLimitsForPoints(points, assignedVeh.iconType, {
              maxCells: 36,
              maxNominatimFallback: 4,
            })
          : undefined;

        const finalAnalysis = analyzeRouteTelemetry({
          vehicle: assignedVeh,
          points,
          fromTsMs: usedFromMs,
          toTsMs: nowMs,
          deepScanMode: false,
          roadSpeedMap,
        });

        const finalMetric: Driver30DayMetrics = {
          distanceKm: finalAnalysis.distanceKm,
          movingTimeMs: finalAnalysis.movingTimeMs,
          idleTimeMs: finalAnalysis.idleTimeMs,
          harshBrakingCount: finalAnalysis.harshBrakingCount,
          sharpTurnsCount: finalAnalysis.sharpTurnsCount,
          harshAccelCount: finalAnalysis.harshAccelCount,
          overspeedCount: finalAnalysis.overspeedCount,
          unverifiedHighSpeedCount: finalAnalysis.unverifiedHighSpeedCount,
          ecoScore: finalAnalysis.ecoScore,
          pointsCount: points.length,
          periodLabel,
          isPartialPeriod,
          roadSpeedVerified: !isSmartRoadMode || Boolean(roadSpeedMap && roadSpeedMap.size > 0),
          source: usedSource,
          updatedAt: Date.now(),
        };

        setMetricsByDriver(prev => ({ ...prev, [driver.id]: finalMetric }));
        saveVehicleHistoryMetricsCache({
          vehicleId: assignedVeh.id,
          trackerNumber: assignedVeh.trackerNumber,
          distanceKm: finalAnalysis.distanceKm,
          movingTimeMs: finalAnalysis.movingTimeMs,
          idleTimeMs: finalAnalysis.idleTimeMs,
          stoppedTimeMs: finalAnalysis.stoppedTimeMs,
          harshBrakingCount: finalAnalysis.harshBrakingCount,
          sharpTurnsCount: finalAnalysis.sharpTurnsCount,
          harshAccelCount: finalAnalysis.harshAccelCount,
          overspeedCount: finalAnalysis.overspeedCount,
          unverifiedHighSpeedCount: finalAnalysis.unverifiedHighSpeedCount,
          ecoScore: finalAnalysis.ecoScore,
          pointsCount: points.length,
          periodLabel,
          fromMs: usedFromMs,
          toMs: nowMs,
          isPartialPeriod,
          roadSpeedVerified: finalMetric.roadSpeedVerified,
          updatedAt: finalMetric.updatedAt,
        });

        setSyncStatusByDriver(prev => ({ ...prev, [driver.id]: '' }));
      }

      if (forceRefresh && showToast) {
        showToast(
          updatedCount > 0
            ? `✅ Eco-Driving atualizado com dados reais!`
            : `ℹ️ Sem novos dados no histórico agora — confira o status em cada cartão.`
        );
      }
    } catch (err) {
      console.warn('Erro ao sincronizar histórico dos motoristas:', err);
      if (forceRefresh && showToast) showToast('⚠️ Não foi possível atualizar a telemetria agora.');
    } finally {
      setIsSyncingMetrics(false);
    }
  }, [drivers, vehicles, fetchFlespiHistory, showToast]);

  useEffect(() => {
    if (fetchFlespiHistory && drivers.length > 0) {
      syncDrivers30DayTelemetry(false);
    }
    // Executa quando motoristas/veículos carregam
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drivers.length, vehicles.length]);

  const handleOpenAddModal = (driverToEdit?: Driver) => {
    if (driverToEdit) {
      setEditingDriver(driverToEdit);
      setFormData({
        name: driverToEdit.name,
        cpf: driverToEdit.cpf,
        cnhNumber: driverToEdit.cnhNumber,
        cnhCategory: driverToEdit.cnhCategory,
        cnhDueDate: driverToEdit.cnhDueDate,
        phoneNumber: driverToEdit.phoneNumber,
        assignedVehicleId: driverToEdit.assignedVehicleId || '',
        photoUrl: driverToEdit.photoUrl || '',
        startDate: driverToEdit.startDate || new Date().toISOString().split('T')[0]
      });
    } else {
      setEditingDriver(null);
      setFormData({
        name: '',
        cpf: '',
        cnhNumber: '',
        cnhCategory: 'B',
        cnhDueDate: new Date(Date.now() + 365 * 86400000).toISOString().split('T')[0],
        phoneNumber: '',
        assignedVehicleId: vehicles[0]?.id || '',
        photoUrl: '',
        startDate: new Date().toISOString().split('T')[0]
      });
    }
    setShowAddModal(true);
  };

  const handleSaveDriver = () => {
    if (!formData.name.trim()) {
      if (showToast) showToast('⚠️ Digite o nome completo do motorista.');
      return;
    }

    const driverId = editingDriver ? editingDriver.id : `driver-${Date.now()}`;
    const existingMetrics = metricsByDriver[driverId];
    const isSameVehicle = editingDriver?.assignedVehicleId === formData.assignedVehicleId;

    const newDriver: Driver = {
      id: driverId,
      name: formData.name.trim(),
      cpf: formData.cpf.trim(),
      cnhNumber: formData.cnhNumber.trim(),
      cnhCategory: formData.cnhCategory,
      cnhDueDate: formData.cnhDueDate,
      phoneNumber: formData.phoneNumber.trim(),
      assignedVehicleId: formData.assignedVehicleId,
      photoUrl: formData.photoUrl,
      safetyScore: isSameVehicle && existingMetrics?.ecoScore != null ? existingMetrics.ecoScore : 0,
      harshBrakingCount: isSameVehicle && existingMetrics ? existingMetrics.harshBrakingCount : 0,
      sharpTurnsCount: isSameVehicle && existingMetrics ? existingMetrics.sharpTurnsCount : 0,
      overspeedCount: isSameVehicle && existingMetrics ? existingMetrics.overspeedCount : 0,
      idleTimeMinutes: isSameVehicle && existingMetrics ? Math.round(existingMetrics.idleTimeMs / 60000) : 0,
      totalTripsCount: editingDriver ? editingDriver.totalTripsCount : 0,
      totalKmDriven: isSameVehicle && existingMetrics ? Math.round(existingMetrics.distanceKm) : 0,
      startDate: formData.startDate
    };

    if (!isSameVehicle || editingDriver?.startDate !== formData.startDate) {
      setMetricsByDriver(prev => {
        const copy = { ...prev };
        delete copy[driverId];
        return copy;
      });
    }

    setDrivers(prev => {
      const exists = prev.some(d => d.id === driverId);
      const next = exists ? prev.map(d => d.id === driverId ? newDriver : d) : [newDriver, ...prev];
      try {
        localStorage.setItem(DRIVERS_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });

    if (isFirestoreEnabled) {
      safeSetDoc(doc(db, 'drivers', newDriver.id), cleanFirestoreData(newDriver), { merge: true }).catch((err) => {
        console.error('Erro ao salvar motorista na nuvem:', err);
      });
    }

    if (showToast) {
      showToast(
        isFirestoreEnabled
          ? `✅ Motorista "${newDriver.name}" salvo na nuvem!`
          : `✅ Motorista "${newDriver.name}" salvo localmente (preview offline).`
      );
    }
    setShowAddModal(false);
  };

  const handleGoogleContactsImport = async () => {
    if (!Capacitor.isNativePlatform()) {
      if (showToast) showToast('ℹ️ Importação do Google Contacts desativada no preview (disponível apenas no APK).');
      return;
    }
    setIsFetchingGoogle(true);
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const credential = (result as any)._tokenResponse?.oauthAccessToken || (result as any).credential?.accessToken;
      
      if (!credential) {
        if (showToast) showToast('❌ Falha ao obter token do Google.');
        return;
      }
      
      const contacts = await fetchGoogleContacts(credential);
      if (contacts.length === 0) {
        if (showToast) showToast('ℹ️ Nenhum contato com telefone encontrado no Google.');
      } else {
        setGoogleContacts(contacts);
        setShowGooglePicker(true);
      }
    } catch (error: any) {
      console.error('Google Contacts Error:', error);
      if (error.code !== 'auth/popup-closed-by-user') {
        if (showToast) showToast('❌ Erro ao conectar com o Google Contacts.');
      }
    } finally {
      setIsFetchingGoogle(false);
    }
  };

  const selectGoogleContact = (c: GoogleContact) => {
    setFormData(prev => ({
      ...prev,
      name: c.name || prev.name,
      phoneNumber: c.phoneNumber || prev.phoneNumber
    }));
    setShowGooglePicker(false);
    if (showToast) showToast(`✅ Dados de "${c.name}" importados!`);
  };

  const handleDeleteDriver = (driverId: string, name: string) => {
    if (confirm(`Tem certeza que deseja excluir o cadastro do motorista ${name}?`)) {
      setDrivers(prev => {
        const next = prev.filter(d => d.id !== driverId);
        try {
          localStorage.setItem(DRIVERS_STORAGE_KEY, JSON.stringify(next));
        } catch {}
        return next;
      });
      if (isFirestoreEnabled) {
        safeDeleteDoc(doc(db, 'drivers', driverId)).catch((err) => {
          console.error('Erro ao excluir motorista na nuvem:', err);
        });
      }
      if (showToast) {
        showToast(
          isFirestoreEnabled
            ? '🗑️ Cadastro do motorista removido da nuvem.'
            : '🗑️ Cadastro do motorista removido localmente (preview offline).'
        );
      }
    }
  };

  const filteredDrivers = drivers.filter(d => 
    (d.name || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    (d.cpf || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    (d.cnhNumber || '').toLowerCase().includes(searchTerm.toLowerCase())
  );

  const getScoreBadge = (score: number | null) => {
    if (score === null) return { label: 'Sem histórico 30d', color: 'bg-slate-100 text-slate-700 border-slate-300' };
    if (score >= 90) return { label: '🌟 Excelente', color: 'bg-emerald-100 text-emerald-800 border-emerald-300' };
    if (score >= 75) return { label: '🟢 Bom', color: 'bg-green-100 text-green-800 border-green-300' };
    if (score >= 60) return { label: '🟡 Regular', color: 'bg-amber-100 text-amber-800 border-amber-300' };
    return { label: '🔴 Atenção', color: 'bg-red-100 text-red-800 border-red-300' };
  };

  const formatIdleHours = (ms: number) => {
    const totalMin = Math.round(ms / 60000);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  };

  const scoredDrivers = drivers
    .map(d => metricsByDriver[d.id]?.ecoScore)
    .filter((s): s is number => typeof s === 'number');

  const averageScore: number | null = scoredDrivers.length > 0
    ? Math.round(scoredDrivers.reduce((acc, s) => acc + s, 0) / scoredDrivers.length)
    : null;

  const fleetWithDriverCount = drivers.filter(d => d.assignedVehicleId && vehicles.some(v => v.id === d.assignedVehicleId)).length;

  return (
    <div className="flex-1 bg-gray-50 flex flex-col h-full overflow-y-auto">
      <div className="p-4 sm:p-6 max-w-6xl mx-auto w-full">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5 bg-white p-4 sm:p-5 rounded-2xl border border-gray-200 shadow-sm">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-blue-50 text-blue-600 shrink-0 mt-0.5">
              <User className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-black text-gray-900 leading-tight">
                Cadastro de Motoristas &amp; Ranking Eco-Driving
              </h1>
              <p className="text-xs sm:text-sm text-gray-500 font-medium mt-0.5">
                Pontuação calculada sobre o histórico real dos últimos 30 dias e limite real de cada via
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
            {fetchFlespiHistory && (
              <button
                onClick={() => syncDrivers30DayTelemetry(true)}
                disabled={isSyncingMetrics}
                className="flex items-center gap-1.5 bg-gray-100 hover:bg-gray-200 text-gray-800 font-bold px-3.5 py-2.5 rounded-xl text-xs transition-all cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                {isSyncingMetrics ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                {isSyncingMetrics ? 'Analisando 30d...' : 'Atualizar 30d'}
              </button>
            )}
            <button
              onClick={() => handleOpenAddModal()}
              className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold px-4 py-2.5 rounded-xl text-xs transition-all shadow-sm cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Cadastrar Motorista
            </button>
          </div>
        </div>

        {!Capacitor.isNativePlatform() && (
          <div className="mb-5 bg-amber-50 border border-amber-200 rounded-2xl p-3.5 flex items-start gap-2.5 text-amber-900 text-xs font-medium">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              <strong>Preview conectado somente ao Flespi:</strong> o histórico real de 30 dias vem diretamente da Flespi ao vivo. A nuvem (Firestore) e a consulta de limites de vias (OpenStreetMap) permanecem desativadas no navegador e funcionam apenas no APK.
            </span>
          </div>
        )}

        {/* Top Summary Badges */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-5">
          <div className="bg-white p-4 rounded-2xl border border-gray-200 shadow-sm flex items-center gap-3">
            <div className="p-3 bg-blue-100 text-blue-600 rounded-xl">
              <User className="w-6 h-6" />
            </div>
            <div>
              <span className="text-xs text-gray-500 font-bold uppercase block">Motoristas Cadastrados</span>
              <span className="text-2xl font-black text-gray-900">{drivers.length}</span>
            </div>
          </div>

          <div className="bg-white p-4 rounded-2xl border border-gray-200 shadow-sm flex items-center gap-3">
            <div className={`p-3 rounded-xl ${
              averageScore === null ? 'bg-slate-100 text-slate-500' :
              averageScore >= 75 ? 'bg-emerald-100 text-emerald-600' :
              averageScore >= 60 ? 'bg-amber-100 text-amber-600' : 'bg-red-100 text-red-600'
            }`}>
              <Award className="w-6 h-6" />
            </div>
            <div>
              <span className="text-xs text-gray-500 font-bold uppercase block">Média Eco-Driving (30 dias)</span>
              <span className={`text-2xl font-black ${
                averageScore === null ? 'text-slate-400' :
                averageScore >= 75 ? 'text-emerald-600' :
                averageScore >= 60 ? 'text-amber-600' : 'text-red-600'
              }`}>
                {averageScore !== null ? `${averageScore} / 100` : 'Sem dados'}
              </span>
            </div>
          </div>

          <div className="bg-white p-4 rounded-2xl border border-gray-200 shadow-sm flex items-center gap-3">
            <div className="p-3 bg-purple-100 text-purple-600 rounded-xl">
              <Car className="w-6 h-6" />
            </div>
            <div>
              <span className="text-xs text-gray-500 font-bold uppercase block">Frota Com Motorista</span>
              <span className="text-2xl font-black text-purple-700">
                {fleetWithDriverCount} {fleetWithDriverCount === 1 ? 'Veículo' : 'Veículos'}
              </span>
            </div>
          </div>
        </div>

        {/* Search Bar */}
        <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm mb-6 flex items-center gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input 
              type="text"
              placeholder="Buscar por nome, CPF ou CNH..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-2 bg-gray-50 border border-gray-200 rounded-xl text-sm outline-none focus:ring-2 focus:ring-blue-500 font-medium"
            />
          </div>
        </div>

        {/* Driver List / Eco-Driving Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-8">
          {filteredDrivers.map(driver => {
            const assignedVeh = vehicles.find(v => v.id === driver.assignedVehicleId);
            const metrics = metricsByDriver[driver.id];
            const hasMetrics = Boolean(metrics && metrics.ecoScore !== null);
            const driverStatusMsg = syncStatusByDriver[driver.id] || '';

            // Quando o histórico de 30d ainda não carregou, usa os parâmetros reais atuais do veículo (sem inventar nota)
            const liveOdometer = assignedVeh ? Math.round(assignedVeh.totalMileage || 0) : 0;
            const liveDailyKm = assignedVeh ? Number((assignedVeh.dailyMileage || 0).toFixed(1)) : 0;
            const liveBraking = assignedVeh?.harshBraking ?? 0;
            const liveTurns = assignedVeh?.sharpTurns ?? 0;
            const liveSpeed = assignedVeh?.speed ?? 0;
            const liveRoadLimit = assignedVeh?.settings?.smartSpeedMode !== false
              ? (assignedVeh?.settings?.detectedRoadSpeed || null)
              : (assignedVeh?.settings?.speedLimit || null);
            const liveOverspeedNow = liveRoadLimit !== null && liveSpeed > liveRoadLimit + 3 ? 1 : 0;

            const harshBraking = hasMetrics ? metrics.harshBrakingCount : liveBraking;
            const sharpTurns = hasMetrics ? metrics.sharpTurnsCount : liveTurns;
            const harshAccel = hasMetrics ? metrics.harshAccelCount : 0;
            const overspeed = hasMetrics ? metrics.overspeedCount : liveOverspeedNow;
            const totalKm = hasMetrics ? metrics.distanceKm : liveDailyKm;
            const idleLabel = hasMetrics ? formatIdleHours(metrics.idleTimeMs) : `${liveSpeed} km/h`;
            const computedScore: number | null = hasMetrics ? metrics.ecoScore : null;
            const scoreBadge = getScoreBadge(computedScore);

            return (
              <div key={driver.id} className="bg-white rounded-2xl border border-gray-200 p-5 shadow-sm hover:shadow-md transition-all flex flex-col justify-between">
                <div>
                  {/* Header Card */}
                  <div className="flex items-start justify-between gap-3 border-b border-gray-100 pb-3 mb-3">
                    <div className="flex items-center gap-3">
                      <div className="w-12 h-12 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center font-black text-lg border-2 border-blue-200 shrink-0">
                        {driver.photoUrl ? (
                          <img src={driver.photoUrl} alt={driver.name} className="w-full h-full object-cover rounded-full" />
                        ) : (
                          driver.name.charAt(0)
                        )}
                      </div>
                      <div>
                        <h3 className="font-extrabold text-gray-900 text-base leading-snug">{driver.name}</h3>
                        <span className="text-xs text-gray-500 font-mono block">CPF: {driver.cpf || 'Não informado'}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => handleOpenAddModal(driver)}
                        className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
                        title="Editar Motorista"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleDeleteDriver(driver.id, driver.name)}
                        className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                        title="Excluir Motorista"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* CNH e Veículo Vinculado */}
                  <div className="grid grid-cols-2 gap-2 text-xs bg-gray-50 p-3 rounded-xl border border-gray-100 mb-3">
                    <div>
                      <span className="text-[10px] text-gray-400 font-bold uppercase block">CNH ({driver.cnhCategory || 'B'})</span>
                      <span className="font-bold text-gray-800 font-mono">{driver.cnhNumber || 'Não informada'}</span>
                    </div>

                    <div>
                      <span className="text-[10px] text-gray-400 font-bold uppercase block">Veículo Atual</span>
                      <span className="font-bold text-blue-700 truncate block">
                        {assignedVeh ? `🚘 ${assignedVeh.name}` : 'Nenhum'}
                      </span>
                    </div>
                  </div>

                  {/* Eco-Driving Score Section */}
                  <div className="mb-3 bg-gradient-to-r from-slate-900 to-slate-800 text-white p-3.5 rounded-xl">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1">
                        <Award className="w-4 h-4 text-amber-400 shrink-0" />
                        Eco-Driving {metrics?.periodLabel ? `(${metrics.periodLabel})` : '(30 dias)'}
                      </span>
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-black border whitespace-nowrap ${scoreBadge.color}`}>
                        {hasMetrics && metrics.isPartialPeriod ? 'Últ. 7 dias' : scoreBadge.label}
                      </span>
                    </div>

                    <div className="flex items-baseline gap-2 mb-2">
                      <span className={`text-3xl font-black font-mono ${
                        computedScore === null ? 'text-slate-300' :
                        computedScore >= 75 ? 'text-emerald-400' :
                        computedScore >= 60 ? 'text-amber-400' : 'text-red-400'
                      }`}>
                        {computedScore !== null ? computedScore : (liveOdometer > 0 ? `${liveOdometer.toLocaleString('pt-BR')} km` : '—')}
                      </span>
                      <span className="text-[11px] text-slate-300 font-bold">
                        {computedScore !== null
                          ? `/ 100 pontos${metrics.source === 'historico_cache' ? ' (relatório)' : ''}`
                          : (assignedVeh ? 'odômetro atual • gere histórico p/ nota' : 'sem veículo')}
                      </span>
                    </div>

                    <div className="w-full bg-slate-700 h-2 rounded-full overflow-hidden">
                      <div 
                        className={`h-full transition-all duration-500 ${
                          computedScore === null ? 'bg-blue-500/40' :
                          computedScore >= 90 ? 'bg-emerald-400' :
                          computedScore >= 75 ? 'bg-green-400' :
                          computedScore >= 60 ? 'bg-amber-400' : 'bg-red-500'
                        }`}
                        style={{ width: `${computedScore ?? (assignedVeh ? 15 : 0)}%` }}
                      />
                    </div>

                    {driverStatusMsg && (
                      <div className="mt-2 text-[10px] text-amber-300 font-medium flex items-center gap-1.5">
                        {isSyncingMetrics && <Loader2 className="w-3 h-3 animate-spin shrink-0" />}
                        <span>{driverStatusMsg}</span>
                      </div>
                    )}
                    {!hasMetrics && assignedVeh && !driverStatusMsg && (
                      <div className="mt-2 text-[10px] text-slate-300 font-medium">
                        Exibindo parâmetros reais atuais do veículo até carregar o histórico de 30 dias (ou gere um relatório em <strong>Histórico</strong>).
                      </div>
                    )}
                  </div>

                  {/* Métricas Telemétricas */}
                  <div className="grid grid-cols-4 gap-1.5 text-center text-xs">
                    <div className="bg-red-50 p-2 rounded-xl border border-red-100">
                      <span className="text-[9px] text-red-600 font-bold block leading-tight">Freadas</span>
                      <span className="font-black text-red-700 text-sm font-mono">{assignedVeh || hasMetrics ? harshBraking : '—'}</span>
                    </div>

                    <div className="bg-amber-50 p-2 rounded-xl border border-amber-100">
                      <span className="text-[9px] text-amber-700 font-bold block leading-tight">Curvas</span>
                      <span className="font-black text-amber-800 text-sm font-mono">{assignedVeh || hasMetrics ? sharpTurns : '—'}</span>
                    </div>

                    <div className="bg-indigo-50 p-2 rounded-xl border border-indigo-100">
                      <span className="text-[9px] text-indigo-700 font-bold block leading-tight">{hasMetrics ? 'Acelerações' : 'Via Atual'}</span>
                      <span className="font-black text-indigo-800 text-sm font-mono">
                        {hasMetrics ? harshAccel : (liveRoadLimit ? `${liveRoadLimit}` : '—')}
                      </span>
                    </div>

                    <div className="bg-rose-50 p-2 rounded-xl border border-rose-100" title="Eventos reais acima do limite da via (OpenStreetMap)">
                      <span className="text-[9px] text-rose-700 font-bold block leading-tight">{hasMetrics ? 'Excesso Via' : 'Excesso Agora'}</span>
                      <span className="font-black text-rose-800 text-sm font-mono">{assignedVeh || hasMetrics ? overspeed : '—'}</span>
                    </div>
                  </div>
                </div>

                {hasMetrics ? (
                  <div className="pt-3 border-t border-gray-100 mt-3 space-y-2">
                    <div className="grid grid-cols-3 gap-1.5 text-center">
                      <div className="bg-emerald-50/70 rounded-lg py-1.5 px-1 border border-emerald-100">
                        <span className="text-[9px] text-emerald-700 font-bold uppercase block leading-tight">Rodando</span>
                        <span className="text-[11px] font-black text-emerald-900 font-mono">{formatIdleHours(metrics.movingTimeMs)}</span>
                      </div>
                      <div className="bg-amber-50/70 rounded-lg py-1.5 px-1 border border-amber-100">
                        <span className="text-[9px] text-amber-700 font-bold uppercase block leading-tight">Ocioso</span>
                        <span className="text-[11px] font-black text-amber-900 font-mono">{idleLabel}</span>
                      </div>
                      <div className="bg-blue-50/70 rounded-lg py-1.5 px-1 border border-blue-100">
                        <span className="text-[9px] text-blue-700 font-bold uppercase block leading-tight">Distância</span>
                        <span className="text-[11px] font-black text-blue-900 font-mono">{totalKm.toLocaleString('pt-BR')} km</span>
                      </div>
                    </div>
                    <div className="text-[11px] text-gray-500 flex items-center justify-between">
                      <span>📞 {driver.phoneNumber || 'Sem telefone'}</span>
                      <span className="text-[10px] font-mono text-gray-400">{metrics.periodLabel}</span>
                    </div>
                  </div>
                ) : (
                  <div className="pt-3 border-t border-gray-100 mt-3 flex items-center justify-between gap-2 text-[11px] text-gray-500 flex-wrap">
                    <span>📞 {driver.phoneNumber || 'Sem telefone'}</span>
                    <div className="flex items-center gap-3 font-mono font-bold text-gray-700">
                      <span title="Velocidade atual do veículo">⚡ {idleLabel}</span>
                      <span>{totalKm.toLocaleString('pt-BR')} km hoje</span>
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {filteredDrivers.length === 0 && (
            <div className="col-span-full bg-white rounded-2xl p-8 border border-gray-200 shadow-sm text-center">
              <User className="w-12 h-12 text-gray-300 mx-auto mb-3" />
              <h3 className="font-bold text-gray-800 text-base mb-1">
                {searchTerm ? 'Nenhum motorista encontrado com este filtro' : 'Nenhum motorista cadastrado ainda'}
              </h3>
              <p className="text-xs text-gray-500 max-w-sm mx-auto mb-4">
                {searchTerm 
                  ? 'Tente buscar por outro termo ou limpe a busca.' 
                  : 'Cadastre os condutores da sua frota para vincular a telemetria dos veículos e monitorar infrações e pontuação Eco-Driving real.'}
              </p>
              {!searchTerm && (
                <button
                  onClick={() => handleOpenAddModal()}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-sm transition-all cursor-pointer"
                >
                  Cadastrar Primeiro Motorista
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Modal Cadastrar / Editar Motorista */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full p-5 border border-gray-200">
            <h3 className="text-lg font-black text-gray-900 mb-1 flex items-center gap-2">
              <User className="w-5 h-5 text-blue-600" />
              <span>{editingDriver ? 'Editar Motorista' : 'Cadastrar Novo Motorista'}</span>
            </h3>
            <p className="text-xs text-gray-500 mb-4">
              Preencha os dados de identificação e vincule a um veículo da frota
            </p>

            <div className="space-y-3">
              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1">Nome Completo:</label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="Ex: Carlos Eduardo Silva"
                  className="w-full bg-gray-50 border border-gray-200 font-bold text-xs rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-gray-700 block mb-1">CPF:</label>
                  <input
                    type="text"
                    value={formData.cpf}
                    onChange={(e) => setFormData({ ...formData, cpf: e.target.value })}
                    placeholder="Ex: 341.892.108-44"
                    className="w-full bg-gray-50 border border-gray-200 font-mono text-xs rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-gray-700 block mb-1 flex justify-between items-center">
                    <span>Telefone / WhatsApp:</span>
                    <div className="flex gap-1.5 items-center">
                      <button
                        type="button"
                        onClick={async () => {
                          const nav = navigator as any;
                          if (nav.contacts && nav.contacts.select) {
                            try {
                              const props = ['name', 'tel'];
                              const opts = {multiple: false};
                              const contacts = await nav.contacts.select(props, opts);
                              if (contacts && contacts.length > 0) {
                                const contact = contacts[0];
                                const name = contact.name && contact.name.length > 0 ? contact.name[0] : '';
                                const tel = contact.tel && contact.tel.length > 0 ? contact.tel[0] : '';
                                
                                setFormData(prev => ({ 
                                  ...prev, 
                                  name: name || prev.name,
                                  phoneNumber: tel || prev.phoneNumber 
                                }));
                                
                                if (showToast) showToast('✅ Contato importado com sucesso!');
                              }
                            } catch (err: any) {
                              console.error('Contact selection error:', err);
                              if (err.name !== 'AbortError') {
                                if (showToast) showToast('❌ Erro ao acessar a agenda do celular.');
                              }
                            }
                          } else {
                            if (showToast) {
                              showToast(
                                Capacitor.isNativePlatform()
                                  ? '⚠️ Agenda local não suportada. Use "Importar Google".'
                                  : '⚠️ Agenda local não suportada neste navegador (no preview, digite o número manualmente).'
                              );
                            }
                          }
                        }}
                        className="text-[10px] text-blue-600 hover:text-blue-800 font-black px-2 py-1 bg-blue-50 rounded-lg transition-colors border border-blue-100 active:scale-95"
                        title="Importar da Agenda Local (Celular)"
                      >
                        📱 Local
                      </button>
                      <button
                        type="button"
                        disabled={isFetchingGoogle || !Capacitor.isNativePlatform()}
                        onClick={handleGoogleContactsImport}
                        className="text-[10px] text-indigo-600 hover:text-indigo-800 font-black px-2 py-1 bg-indigo-50 rounded-lg transition-colors border border-indigo-100 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                        title={
                          Capacitor.isNativePlatform()
                            ? 'Importar do Google Contacts'
                            : 'Google Contacts desativado no preview (disponível apenas no APK)'
                        }
                      >
                        {isFetchingGoogle ? '⏳...' : Capacitor.isNativePlatform() ? '☁️ Google' : '☁️ Google (APK)'}
                      </button>
                    </div>
                  </label>
                  <input
                    type="text"
                    value={formData.phoneNumber}
                    onChange={(e) => setFormData({ ...formData, phoneNumber: e.target.value })}
                    placeholder="Ex: (11) 98765-4321"
                    className="w-full bg-gray-50 border border-gray-200 font-mono text-xs rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-1">
                  <label className="text-xs font-bold text-gray-700 block mb-1">Cat. CNH:</label>
                  <select
                    value={formData.cnhCategory}
                    onChange={(e) => setFormData({ ...formData, cnhCategory: e.target.value as any })}
                    className="w-full bg-gray-50 border border-gray-200 font-bold text-xs rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
                  >
                    <option value="A">A (Moto)</option>
                    <option value="B">B (Carro)</option>
                    <option value="AB">AB (Moto e Carro)</option>
                    <option value="C">C (Caminhão)</option>
                    <option value="D">D (Ônibus/Van)</option>
                    <option value="E">E (Carreta)</option>
                  </select>
                </div>

                <div className="col-span-2">
                  <label className="text-xs font-bold text-gray-700 block mb-1">Número CNH:</label>
                  <input
                    type="text"
                    value={formData.cnhNumber}
                    onChange={(e) => setFormData({ ...formData, cnhNumber: e.target.value })}
                    placeholder="Ex: 08912347101"
                    className="w-full bg-gray-50 border border-gray-200 font-mono text-xs rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1">Data de Início:</label>
                <input
                  type="date"
                  value={formData.startDate}
                  onChange={(e) => setFormData({ ...formData, startDate: e.target.value })}
                  className="w-full bg-gray-50 border border-gray-200 font-bold text-xs rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
                />
              </div>

              <div>
                <label className="text-xs font-bold text-gray-700 block mb-1">Veículo Vinculado:</label>
                <select
                  value={formData.assignedVehicleId}
                  onChange={(e) => setFormData({ ...formData, assignedVehicleId: e.target.value })}
                  className="w-full bg-gray-50 border border-gray-200 font-bold text-xs rounded-xl p-2.5 text-gray-800 outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
                >
                  <option value="">Sem veículo (Livre)</option>
                  {vehicles.map(v => (
                    <option key={v.id} value={v.id}>
                      🚘 {v.name} ({v.licensePlate || 'Sem placa'})
                    </option>
                  ))}
                </select>
              </div>

              {/* Visualização da Telemetria Real do Veículo Vinculado */}
              {(() => {
                const selectedVeh = vehicles.find(v => v.id === formData.assignedVehicleId);
                if (selectedVeh) {
                  return (
                    <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                          <Award className="w-4 h-4 text-emerald-600" /> Sensores do Veículo ({selectedVeh.name})
                        </span>
                        <span className="text-[10px] font-mono text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full font-bold">
                          Telemetria Ativa
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-center text-xs">
                        <div className="bg-white p-2 rounded-xl border border-gray-200">
                          <span className="text-[10px] text-gray-500 font-bold block">Freadas</span>
                          <span className="font-black text-gray-800 font-mono">{selectedVeh.harshBraking || 0}</span>
                        </div>
                        <div className="bg-white p-2 rounded-xl border border-gray-200">
                          <span className="text-[10px] text-gray-500 font-bold block">Curvas</span>
                          <span className="font-black text-gray-800 font-mono">{selectedVeh.sharpTurns || 0}</span>
                        </div>
                        <div className="bg-white p-2 rounded-xl border border-gray-200">
                          <span className="text-[10px] text-gray-500 font-bold block">Velocidade</span>
                          <span className="font-black text-blue-700 font-mono">{selectedVeh.speed || 0} km/h</span>
                        </div>
                      </div>
                      <div className="text-[11px] text-gray-500 flex justify-between pt-1 font-medium">
                        <span>Odômetro: <strong className="text-gray-800 font-mono">{Math.round(selectedVeh.totalMileage || selectedVeh.dailyMileage || 0).toLocaleString('pt-BR')} km</strong></span>
                        <span>Placa: <strong className="text-gray-800 font-mono">{selectedVeh.licensePlate || 'S/ placa'}</strong></span>
                      </div>
                    </div>
                  );
                }
                return (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800">
                    ℹ️ Selecione um veículo da frota acima para vincular os dados telemétricos e pontuação Eco-Driving real a este motorista.
                  </div>
                );
              })()}
            </div>

            <div className="flex items-center gap-2 mt-5">
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="flex-1 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold rounded-xl transition-colors cursor-pointer"
              >
                Cancelar
              </button>

              <button
                type="button"
                onClick={() => handleSaveDriver()}
                className="flex-1 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl transition-colors cursor-pointer shadow-sm"
              >
                Salvar Motorista
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Google Contacts Picker Modal */}
      {showGooglePicker && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-md z-[100] flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full h-[80vh] flex flex-col overflow-hidden border border-gray-100">
            <div className="p-5 bg-indigo-600 text-white flex justify-between items-center">
              <div>
                <h3 className="text-lg font-black flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-amber-300" />
                  Seus Contatos do Google
                </h3>
                <p className="text-[10px] text-indigo-100 font-bold opacity-80 uppercase tracking-widest">
                  Selecione um motorista para importar
                </p>
              </div>
              <button onClick={() => setShowGooglePicker(false)} className="p-2 hover:bg-white/20 rounded-full transition-colors">
                <X className="w-6 h-6" />
              </button>
            </div>

            <div className="p-4 bg-gray-50 border-b border-gray-200">
              <div className="relative">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Pesquisar na agenda do Google..."
                  value={googleSearch}
                  onChange={(e) => setGoogleSearch(e.target.value)}
                  className="w-full pl-9 pr-4 py-2.5 bg-white border border-gray-200 rounded-xl text-sm outline-none focus:ring-2 focus:ring-indigo-500 font-medium"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {googleContacts
                .filter(c => c.name.toLowerCase().includes(googleSearch.toLowerCase()) || c.phoneNumber.includes(googleSearch))
                .map((contact, idx) => (
                  <button
                    key={idx}
                    onClick={() => selectGoogleContact(contact)}
                    className="w-full p-4 rounded-2xl hover:bg-indigo-50 transition-all flex items-center justify-between text-left group border border-transparent hover:border-indigo-100 cursor-pointer"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-indigo-100 text-indigo-600 flex items-center justify-center font-black text-sm">
                        {contact.name.charAt(0).toUpperCase()}
                      </div>
                      <div>
                        <div className="font-bold text-gray-900 group-hover:text-indigo-700 transition-colors">{contact.name}</div>
                        <div className="text-[11px] text-gray-500 font-mono">{contact.phoneNumber}</div>
                      </div>
                    </div>
                    <Plus className="w-4 h-4 text-gray-300 group-hover:text-indigo-500 transition-colors" />
                  </button>
                ))}
            </div>
            
            <div className="p-4 bg-gray-50 border-t border-gray-100 text-center">
              <p className="text-[10px] text-gray-400 font-bold uppercase">
                {googleContacts.length} contatos sincronizados
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
