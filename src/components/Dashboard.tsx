import React, { useState, useEffect } from 'react';
import { PieChart, Pie, Cell, ResponsiveContainer, Legend, Tooltip, BarChart, Bar, XAxis, YAxis, CartesianGrid } from 'recharts';
import { Vehicle } from '../types';
import { ChevronDown, ChevronUp, Car, Activity, Zap, ShieldCheck, AlertTriangle, Radio, Navigation, Gauge, MapPin, ArrowLeft, LogOut } from 'lucide-react';
import { getRealAddress, getCachedAddress, getRealRoadSpeedLimit, getCachedRoadSpeed, determineRoadSpeedLimit, RoadSpeedInfo } from '../lib/geocoding';
import FlespiDiagnosticoIa from './FlespiDiagnosticoIa';
import { getVehicleDynamicColor, getVehicleColorStyles } from '../utils/vehicleColors';

function DashboardAddress({ lat, lng }: { lat: number; lng: number }) {
  const [address, setAddress] = useState<string>(() => getCachedAddress(lat, lng) || 'Consultando endereço real...');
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

function DashboardRoadSpeed({ vehicle }: { vehicle: Vehicle }) {
  const [speedInfo, setSpeedInfo] = useState<RoadSpeedInfo | null>(() => {
    const cached = getCachedRoadSpeed(vehicle.lat, vehicle.lng, vehicle.iconType);
    if (cached) return cached;
    const cachedAddr = getCachedAddress(vehicle.lat, vehicle.lng);
    if (cachedAddr && !cachedAddr.startsWith('Lat:')) {
      return determineRoadSpeedLimit(cachedAddr, undefined, undefined, vehicle.iconType);
    }
    return null;
  });

  useEffect(() => {
    let isMounted = true;
    if (!vehicle.lat || !vehicle.lng) return;

    const cached = getCachedRoadSpeed(vehicle.lat, vehicle.lng, vehicle.iconType);
    if (cached) {
      setSpeedInfo(cached);
    }

    getRealRoadSpeedLimit(vehicle.lat, vehicle.lng, vehicle.iconType).then((info) => {
      if (isMounted && info) {
        setSpeedInfo(info);
      }
    }).catch(() => {});

    return () => { isMounted = false; };
  }, [vehicle.lat, vehicle.lng, vehicle.iconType]);

  const isSmart = vehicle.settings?.smartSpeedMode !== false;
  const limitValue: number | null = isSmart
    ? (vehicle.settings?.detectedRoadSpeed ?? speedInfo?.speedLimit ?? null)
    : (vehicle.settings?.speedLimit ?? null);

  return (
    <div className="bg-white p-3 rounded-xl border border-gray-200 shadow-sm">
      <span className="text-gray-500 block mb-0.5">Limite da Via (Satélite)</span>
      <div className="flex items-center gap-2">
        <strong className="text-gray-900 text-sm font-bold flex items-center gap-1 font-mono">
          <Gauge className="w-4 h-4 text-emerald-600" />
          {limitValue != null ? `${limitValue} km/h` : 'N/D'}
        </strong>
        {limitValue != null && speedInfo?.roadType && (
          <span className="text-[10px] bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded font-medium truncate max-w-[140px]" title={speedInfo.roadType}>
            {speedInfo.roadType.split('(')[0].trim()}
          </span>
        )}
      </div>
    </div>
  );
}

export default function Dashboard({ vehicles, onBackToMap, onShareVehicle }: { vehicles: Vehicle[]; onBackToMap?: () => void; onShareVehicle?: (v: Vehicle) => void }) {
  const [selectedFilter, setSelectedFilter] = useState<'all' | 'moving' | 'stopped' | 'maintenance'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showDevices, setShowDevices] = useState(true);

  const filterByStatus = (list: Vehicle[]) => {
    return list.filter(v => {
      if (selectedFilter === 'moving') return v.status === 'Moving' || v.status === 'IgnitionOn';
      if (selectedFilter === 'stopped') return v.status === 'Stopped' || v.status === 'IgnitionOff';
      if (selectedFilter === 'maintenance') return v.status === 'Maintenance' || v.status === 'NoBattery' || v.status === 'Alarm' || v.status === 'Offline';
      return true;
    });
  };

  const displayedVehicles = filterByStatus(vehicles);

  const totalVehicles = vehicles.length;
  const movingVehicles = vehicles.filter(v => v.status === 'Moving' || v.status === 'IgnitionOn').length;
  const stoppedVehicles = vehicles.filter(v => v.status === 'Stopped' || v.status === 'IgnitionOff').length;
  const maintenanceVehicles = vehicles.filter(v => v.status === 'Maintenance' || v.status === 'NoBattery' || v.status === 'Alarm' || v.status === 'Offline').length;
  const onlineWithSatellites = vehicles.filter(v => v.status !== 'Offline' && v.lat !== 0 && v.lng !== 0).length;

  const totalMileage = Math.round(vehicles.reduce((acc, v) => acc + (v.totalMileage || 0), 0)).toLocaleString('pt-BR');
  const totalDailyMileage = Math.round(vehicles.reduce((acc, v) => acc + (v.dailyMileage || 0), 0)).toLocaleString('pt-BR');
  const avgSpeed = totalVehicles > 0 ? (vehicles.reduce((acc, v) => acc + (v.speed || 0), 0) / totalVehicles).toFixed(1) : '0';

  const statusData = [
    { name: 'Com Sinal de Internet (Verde)', value: stoppedVehicles },
    { name: 'Ligado (Azul)', value: movingVehicles },
    { name: 'Sem Sinal de Internet (Vermelho)', value: maintenanceVehicles },
  ];
  const COLORS = ['#16a34a', '#2563eb', '#dc2626'];

  
  const vehicleMileageData = vehicles.slice(0, 8).map(v => ({
    name: v.name || v.licensePlate || 'Veículo',
    km: Math.round(v.totalMileage || 0)
  }));

  const drivingBehaviorData = vehicles.slice(0, 8).map(v => ({
    name: v.name || v.licensePlate || 'Veículo',
    Curvas: v.sharpTurns || 0,
    Frenagens: v.harshBraking || 0
  }));

  const speedData = vehicles.slice(0, 8).map(v => {
    const limit = v.settings?.smartSpeedMode
      ? (v.settings?.detectedRoadSpeed ?? null)
      : (v.settings?.speedLimit ?? null);
    return {
      name: v.name || v.licensePlate || 'Veículo',
      Velocidade: v.speed || 0,
      Limite: limit
    };
  });


  const toggleExpand = (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setExpandedId(prev => (prev === id ? null : id));
  };

  return (
    <div className="flex-grow p-4 sm:p-6 overflow-y-auto bg-gray-50/50">
      <div className="max-w-7xl mx-auto space-y-6">
        
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-4 sm:p-5 rounded-2xl border border-gray-200 shadow-sm">
          <div>
            <h2 className="text-2xl font-bold text-gray-950 tracking-tight flex items-center gap-2">
              <Activity className="w-7 h-7 text-blue-600" />
              Painel Geral da Frota e Rastreadores
            </h2>
            <p className="text-sm text-gray-600 mt-1">
              Visão geral da telemetria veicular, sinal de satélites GPS/GNSS e métricas em tempo real.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 shadow-sm border border-emerald-200">
              <Radio className="w-3.5 h-3.5 mr-1.5 text-emerald-600 animate-pulse" />
              {onlineWithSatellites} / {totalVehicles} com Sinal de Satélite 🛰️
            </span>

            
          </div>
        </div>

        {/* Flespi & AI Diagnostic Widget */}
        <FlespiDiagnosticoIa vehicles={vehicles} />

        {/* KPI Cards Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div 
            onClick={() => setSelectedFilter('all')}
            className={`p-5 rounded-2xl border transition-all cursor-pointer bg-white shadow-sm hover:shadow-md ${
              selectedFilter === 'all' ? 'border-blue-500 ring-2 ring-blue-500/10' : 'border-gray-200'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-500">Total da Frota</span>
              <div className="p-2.5 bg-blue-50 text-blue-600 rounded-xl"><Car className="w-5 h-5" /></div>
            </div>
            <div className="mt-3 flex items-baseline justify-between">
              <span className="text-3xl font-extrabold text-gray-900">{totalVehicles}</span>
              <span className="text-xs font-medium text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full">Sincronizados</span>
            </div>
          </div>

          <div 
            onClick={() => setSelectedFilter('moving')}
            className={`p-5 rounded-2xl border transition-all cursor-pointer bg-white shadow-sm hover:shadow-md ${
              selectedFilter === 'moving' ? 'border-blue-500 ring-2 ring-blue-500/10' : 'border-gray-200'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-500">Ligados</span>
              <div className="p-2.5 bg-blue-50 text-blue-600 rounded-xl"><Zap className="w-5 h-5" /></div>
            </div>
            <div className="mt-3 flex items-baseline justify-between">
              <span className="text-3xl font-extrabold text-blue-600">{movingVehicles}</span>
              <span className="text-xs font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full">Azul • Ligado</span>
            </div>
          </div>

          <div 
            onClick={() => setSelectedFilter('stopped')}
            className={`p-5 rounded-2xl border transition-all cursor-pointer bg-white shadow-sm hover:shadow-md ${
              selectedFilter === 'stopped' ? 'border-emerald-500 ring-2 ring-emerald-500/10' : 'border-gray-200'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-500">Com Sinal de Internet</span>
              <div className="p-2.5 bg-emerald-50 text-emerald-600 rounded-xl"><Radio className="w-5 h-5" /></div>
            </div>
            <div className="mt-3 flex items-baseline justify-between">
              <span className="text-3xl font-extrabold text-emerald-600">{stoppedVehicles}</span>
              <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">Verde • Conectado</span>
            </div>
          </div>

          <div 
            onClick={() => setSelectedFilter('maintenance')}
            className={`p-5 rounded-2xl border transition-all cursor-pointer bg-white shadow-sm hover:shadow-md ${
              selectedFilter === 'maintenance' ? 'border-red-500 ring-2 ring-red-500/10' : 'border-gray-200'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-500">Sem Sinal de Internet</span>
              <div className="p-2.5 bg-red-50 text-red-600 rounded-xl"><AlertTriangle className="w-5 h-5" /></div>
            </div>
            <div className="mt-3 flex items-baseline justify-between">
              <span className="text-3xl font-extrabold text-red-600">{maintenanceVehicles}</span>
              <span className="text-xs font-semibold text-red-700 bg-red-50 px-2 py-0.5 rounded-full">Vermelho • Sem Sinal</span>
            </div>
          </div>
        </div>

        {/* Telemetry Secondary Stats Bar */}
        <div className="bg-white p-4 rounded-2xl shadow-sm border border-gray-200 text-center">
          <div className="p-3 bg-gray-50 rounded-xl inline-block w-full">
            <span className="text-[10px] uppercase font-bold text-gray-500 block">Velocidade Média da Frota</span>
            <span className="text-base font-extrabold text-emerald-600">{avgSpeed} km/h</span>
          </div>
        </div>

        {/* Charts Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Status Pie Chart */}
          <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-200 flex flex-col">
            <h3 className="text-lg font-bold text-gray-900 mb-1">Status Operacional da Frota</h3>
            <p className="text-xs text-gray-500 mb-4">Proporção de veículos em movimento, parados e offline</p>
            <div className="h-72 w-full flex-grow flex items-center justify-center">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={statusData}
                    cx="50%"
                    cy="50%"
                    innerRadius={70}
                    outerRadius={100}
                    paddingAngle={6}
                    dataKey="value"
                    label={({ name, percent }) => `${name} (${(percent * 100).toFixed(0)}%)`}
                  >
                    {statusData.map((_entry, index) => (
                      <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                  <Legend />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Aditional Charts Row */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mt-6">
          {/* Behavior Bar Chart */}
          <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-200 flex flex-col">
            <h3 className="text-lg font-bold text-gray-900 mb-1">Comportamento de Condução</h3>
            <p className="text-xs text-gray-500 mb-4">Eventos de curvas e frenagens bruscas por veículo</p>
            <div className="h-72 w-full flex-grow">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={drivingBehaviorData} margin={{ top: 10, right: 10, left: -20, bottom: 25 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f3f4f6" />
                  <XAxis dataKey="name" angle={-20} textAnchor="end" interval={0} height={40} tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend verticalAlign="top" height={36} iconType="circle" />
                  <Bar dataKey="Curvas" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Frenagens" fill="#ef4444" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Speed Bar Chart */}
          <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-200 flex flex-col">
            <h3 className="text-lg font-bold text-gray-900 mb-1">Velocidade Atual vs. Limite</h3>
            <p className="text-xs text-gray-500 mb-4">Métrica de velocidade em tempo real comparada ao limite da via</p>
            <div className="h-72 w-full flex-grow">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={speedData} margin={{ top: 10, right: 10, left: -20, bottom: 25 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f3f4f6" />
                  <XAxis dataKey="name" angle={-20} textAnchor="end" interval={0} height={40} tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend verticalAlign="top" height={36} iconType="circle" />
                  <Bar dataKey="Velocidade" fill="#10b981" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Limite" fill="#94a3b8" radius={[4, 4, 0, 0]} opacity={0.5} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>


        {/* Vehicles List Section */}
        {showDevices && (
          <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden flex flex-col">
            <div className="p-5 bg-blue-50/60 border-b border-gray-200 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-blue-600 text-white rounded-lg shadow-sm">
                  <Car className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">Veículos e Rastreadores na Frota</h3>
                  <p className="text-xs text-gray-600">{displayedVehicles.length} unidades exibidas • Sinal Satélite e Telemetria</p>
                </div>
              </div>
              <button
                onClick={() => setShowDevices(false)}
                className="px-3 py-1.5 bg-white text-gray-700 border border-gray-300 rounded-lg text-xs font-semibold hover:bg-gray-50 transition-colors"
              >
                Ocultar Lista
              </button>
            </div>

            <div className="divide-y divide-gray-100 overflow-y-auto max-h-[500px]">
              {displayedVehicles.length === 0 ? (
                <div className="p-8 text-center text-sm text-gray-500">Nenhum veículo encontrado para este filtro.</div>
              ) : (
                displayedVehicles.map((vehicle) => {
                  const isExpanded = expandedId === vehicle.id;
                  return (
                    <div key={vehicle.id} className="transition-colors hover:bg-blue-50/20">
                      <div 
                        onClick={(e) => toggleExpand(vehicle.id, e)}
                        className="p-4 flex items-center justify-between cursor-pointer group select-none"
                        role="button"
                        tabIndex={0}
                      >
                        <div className="flex items-center gap-3">
                          {(() => {
                            const dynColor = getVehicleDynamicColor(vehicle);
                            return (
                              <div 
                                className="w-10 h-10 rounded-xl flex items-center justify-center text-xl shadow-sm border border-gray-200 transition-colors"
                                style={{ backgroundColor: dynColor + '20', color: dynColor }}
                              >
                                🚗
                              </div>
                            );
                          })()}
                          <div>
                            <h4 className="text-sm font-bold text-gray-900 group-hover:text-blue-600 transition-colors flex items-center gap-1.5">
                              {vehicle.name}
                              {vehicle.settings?.isBlocked && (
                                <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.2 rounded font-bold">Bloqueado</span>
                              )}
                            </h4>
                            <p className="text-xs font-mono text-gray-500">Placa: {vehicle.licensePlate || 'N/A'} • IMEI/ID: {vehicle.trackerNumber || 'TK303G'}</p>
                          </div>
                        </div>

                        <div className="flex items-center gap-3">
                          {(() => {
                            const isOffline = vehicle.status === 'Offline' || vehicle.status === 'NoBattery';
                            const isLigado = !isOffline && (vehicle.status === 'Moving' || vehicle.status === 'IgnitionOn' || (vehicle.speed || 0) >= 4);

                            return (
                              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                                isOffline ? 'bg-red-100 text-red-800 border border-red-200' :
                                isLigado ? 'bg-blue-100 text-blue-800 border border-blue-200' :
                                'bg-emerald-100 text-emerald-800 border border-emerald-200'
                              }`}>
                                {isOffline ? '🔴 Sem Sinal de Internet' :
                                 isLigado ? (vehicle.speed && vehicle.speed >= 4 ? `🔵 Ligado (${Math.round(vehicle.speed)} km/h)` : '🔵 Ligado') :
                                 '🟢 Com Sinal de Internet'}
                              </span>
                            );
                          })()}
                          <button
                            type="button"
                            onClick={(e) => toggleExpand(vehicle.id, e)}
                            className="p-2 rounded-lg bg-gray-100 group-hover:bg-blue-600 group-hover:text-white text-gray-600 transition-all flex items-center gap-1 text-xs font-medium shadow-sm"
                          >
                            <span>{isExpanded ? 'Recolher' : 'Expandir'}</span>
                            {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="px-5 pb-5 pt-2 bg-blue-50/40 border-t border-blue-100 space-y-3 animate-fadeIn">
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                            <div className="bg-white p-3 rounded-xl border border-gray-200 shadow-sm">
                              <span className="text-gray-500 block mb-0.5">Velocidade Atual</span>
                              <strong className="text-gray-900 text-sm font-bold">{vehicle.speed || 0} km/h</strong>
                            </div>
                            <div className="bg-white p-3 rounded-xl border border-gray-200 shadow-sm">
                              <span className="text-gray-500 block mb-0.5">Bateria Interna</span>
                              <strong className="text-gray-900 text-sm font-bold">{vehicle.batteryLevel != null ? `${Math.round(vehicle.batteryLevel)}%` : 'N/D'}</strong>
                            </div>
                          </div>

                          <div className="text-xs">
                            <DashboardRoadSpeed vehicle={vehicle} />
                          </div>

                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3 rounded-xl border border-gray-200 shadow-sm">
                            <div className="flex-1">
                              <span className="text-[10px] text-gray-500 font-medium block mb-1">Endereço Preciso (Localização Real)</span>
                              <DashboardAddress lat={vehicle.lat} lng={vehicle.lng} />
                            </div>
                            {onShareVehicle && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onShareVehicle(vehicle);
                                }}
                                className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-extrabold text-xs rounded-xl shadow flex items-center justify-center gap-1.5 transition-all shrink-0 cursor-pointer"
                              >
                                <span>🔗</span>
                                <span>Compartilhar (WhatsApp/SMS)</span>
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
