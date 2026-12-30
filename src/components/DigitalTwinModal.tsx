import React, { useState } from 'react';
import { Vehicle } from '../types';
import { X, Gauge, Zap, Wrench, ShieldCheck, AlertTriangle, Compass, Activity, Eye } from 'lucide-react';
import { AddressDisplay } from './AddressDisplay';

interface DigitalTwinModalProps {
  vehicle: Vehicle;
  onClose: () => void;
  onOpenMaintenance?: () => void;
}

export default function DigitalTwinModal({ vehicle, onClose, onOpenMaintenance }: DigitalTwinModalProps) {
  const [activeTab, setActiveTab] = useState<'twin' | 'birds_eye'>('twin');

  const currentKm = typeof vehicle.totalMileage === 'number' ? Math.round(vehicle.totalMileage) : null;
  const batteryVolt = typeof vehicle.externalVoltage === 'number' && vehicle.externalVoltage > 0 ? vehicle.externalVoltage : null;
  const batteryLevel = typeof vehicle.batteryLevel === 'number' ? Math.round(vehicle.batteryLevel) : null;
  const isPowerCut = Boolean(vehicle.powerCut || vehicle.status === 'NoBattery');
  const satellites = typeof vehicle.satellites === 'number' ? vehicle.satellites : null;
  const hdop = typeof vehicle.hdop === 'number' ? vehicle.hdop : null;
  const heading = typeof vehicle.heading === 'number' ? Math.round(vehicle.heading) : null;
  const isIgnitionOn = vehicle.status === 'Moving' || vehicle.status === 'IgnitionOn';
  const hasValidCoords = Boolean(vehicle.lat && vehicle.lng && (vehicle.lat !== 0 || vehicle.lng !== 0));
  const lastUpdateStr = vehicle.lastTelemetryTime
    ? new Date(vehicle.lastTelemetryTime).toLocaleString('pt-BR')
    : 'N/D';
  const statusLabel = (() => {
    switch (vehicle.status) {
      case 'Moving': return 'Em movimento';
      case 'IgnitionOn': return 'Ignição ligada';
      case 'IgnitionOff': return 'Ignição desligada';
      case 'Stopped': return 'Parado';
      case 'NoBattery': return 'Corte de energia';
      case 'Offline': return 'Offline';
      case 'Alarm': return 'Alerta';
      case 'Maintenance': return 'Manutenção';
      default: return vehicle.status;
    }
  })();

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-md z-[9999] flex items-center justify-center p-3 sm:p-5 animate-fadeIn pointer-events-auto">
      <div className="bg-slate-900 text-white rounded-3xl border border-slate-700 shadow-2xl max-w-4xl w-full flex flex-col overflow-hidden max-h-[92vh]">
        {/* Header */}
        <div className="p-4 sm:p-5 bg-slate-800 border-b border-slate-700 flex items-center justify-between shrink-0 gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 bg-blue-600/30 border border-blue-500/50 rounded-2xl text-2xl shadow shrink-0">
              <Activity className="w-5 h-5 text-blue-300" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base sm:text-lg font-black text-white truncate">{vehicle.name}</h3>
                {vehicle.licensePlate && (
                  <span className="text-xs font-mono bg-blue-600/30 text-blue-300 border border-blue-500/40 px-2 py-0.5 rounded-full font-bold">
                    {vehicle.licensePlate}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 font-medium">
                Telemetria Real do Rastreador • Atualizado: {lastUpdateStr}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="bg-slate-900 p-1 rounded-2xl border border-slate-700 flex items-center gap-1">
              <button
                type="button"
                onClick={() => setActiveTab('twin')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                  activeTab === 'twin' ? 'bg-blue-600 text-white shadow' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Gauge className="w-3.5 h-3.5" />
                <span>Telemetria</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('birds_eye')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                  activeTab === 'birds_eye' ? 'bg-blue-600 text-white shadow' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Compass className="w-3.5 h-3.5" />
                <span>Bússola GPS</span>
              </button>
            </div>

            <button
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-white hover:bg-slate-700 rounded-2xl transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-6">
          {activeTab === 'twin' ? (
            <>
              {/* Real Sensor Status Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-slate-800/80 p-3.5 rounded-2xl border border-slate-700/80 flex items-center gap-3">
                  <div className={`p-2.5 rounded-xl ${isIgnitionOn ? 'bg-emerald-500/20 text-emerald-400' : 'bg-slate-700/60 text-slate-300'}`}>
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-[10px] uppercase font-bold text-slate-400 block">Status / Ignição</span>
                    <span className="text-sm font-black text-white">{statusLabel}</span>
                  </div>
                </div>

                <div className="bg-slate-800/80 p-3.5 rounded-2xl border border-slate-700/80 flex items-center gap-3">
                  <div className={`p-2.5 rounded-xl ${isPowerCut ? 'bg-red-500/20 text-red-400 animate-pulse' : 'bg-emerald-500/20 text-emerald-400'}`}>
                    {isPowerCut ? <AlertTriangle className="w-5 h-5" /> : <Zap className="w-5 h-5" />}
                  </div>
                  <div>
                    <span className="text-[10px] uppercase font-bold text-slate-400 block">Tensão Externa</span>
                    <span className="text-sm font-black text-white font-mono">
                      {isPowerCut ? 'Corte 12V' : (batteryVolt !== null ? `${batteryVolt.toFixed(1)}V` : 'N/D')}
                    </span>
                  </div>
                </div>

                <div className="bg-slate-800/80 p-3.5 rounded-2xl border border-slate-700/80 flex items-center gap-3">
                  <div className="p-2.5 bg-blue-500/20 text-blue-400 rounded-xl">
                    <Gauge className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-[10px] uppercase font-bold text-slate-400 block">Velocidade</span>
                    <span className="text-sm font-black text-white font-mono">
                      {vehicle.status === 'Offline' ? '0 km/h' : `${Math.round(vehicle.speed || 0)} km/h`}
                    </span>
                  </div>
                </div>

                <div className="bg-slate-800/80 p-3.5 rounded-2xl border border-slate-700/80 flex items-center gap-3">
                  <div className="p-2.5 bg-purple-500/20 text-purple-400 rounded-xl">
                    <Eye className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-[10px] uppercase font-bold text-slate-400 block">Sinal GPS</span>
                    <span className="text-sm font-black text-emerald-400 font-mono">
                      {satellites !== null ? `${satellites} Sat.` : 'N/D'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Real Telemetry Schematic */}
              <div className="bg-slate-950 p-5 sm:p-6 rounded-3xl border border-slate-800 space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="text-xs font-bold uppercase tracking-wider text-blue-400 flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${vehicle.flespiConnected ? 'bg-emerald-400' : 'bg-slate-500'}`}></span>
                    Leituras Reais Recebidas do Rastreador
                  </div>
                  <span className="text-[11px] font-mono text-slate-400">
                    IMEI: {vehicle.trackerNumber || 'N/D'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                  <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5">
                    <span className="text-[10px] uppercase font-bold text-slate-400 block mb-1">Bateria Interna</span>
                    <span className="text-sm font-black text-white font-mono">
                      {batteryLevel !== null ? `${batteryLevel}%` : 'N/D'}
                    </span>
                  </div>

                  <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5">
                    <span className="text-[10px] uppercase font-bold text-slate-400 block mb-1">Precisão HDOP</span>
                    <span className="text-sm font-black text-white font-mono">
                      {hdop !== null ? hdop.toFixed(2) : 'N/D'}
                    </span>
                  </div>

                  <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5">
                    <span className="text-[10px] uppercase font-bold text-slate-400 block mb-1">Direção (Heading)</span>
                    <span className="text-sm font-black text-white font-mono">
                      {heading !== null ? `${heading}°` : 'N/D'}
                    </span>
                  </div>

                  <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5">
                    <span className="text-[10px] uppercase font-bold text-slate-400 block mb-1">Coordenadas GPS</span>
                    <span className="text-xs font-bold text-slate-200 font-mono">
                      {hasValidCoords ? `${vehicle.lat.toFixed(5)}, ${vehicle.lng.toFixed(5)}` : 'N/D'}
                    </span>
                  </div>

                  <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 sm:col-span-2">
                    <span className="text-[10px] uppercase font-bold text-slate-400 block mb-1">Localização Atual</span>
                    <div className="text-xs text-slate-200 font-medium">
                      {hasValidCoords ? <AddressDisplay lat={vehicle.lat} lng={vehicle.lng} /> : 'Sem coordenadas recebidas'}
                    </div>
                  </div>
                </div>

                <p className="text-[11px] text-slate-400 bg-slate-900/60 border border-slate-800/80 rounded-xl px-3 py-2">
                  Este rastreador não reporta temperatura do motor, desgaste de freios, nível real de tanque ou sensores de estacionamento. Somente parâmetros reais transmitidos pelo equipamento são exibidos.
                </p>

                <div className="w-full flex items-center justify-between flex-wrap gap-2 text-xs text-slate-400 pt-3 border-t border-slate-800">
                  <span>
                    Odômetro: <strong className="text-white font-mono">{currentKm !== null ? `${currentKm.toLocaleString('pt-BR')} km` : 'N/D'}</strong>
                  </span>
                  {onOpenMaintenance && (
                    <button
                      type="button"
                      onClick={onOpenMaintenance}
                      className="text-xs bg-amber-600 hover:bg-amber-500 text-white px-3 py-1.5 rounded-xl font-bold transition-all shadow flex items-center gap-1.5 cursor-pointer"
                    >
                      <Wrench className="w-3.5 h-3.5" />
                      <span>Ver Quadro de Manutenção</span>
                    </button>
                  )}
                </div>
              </div>
            </>
          ) : (
            /* Real GPS Heading & Compass View (no fake proximity radar) */
            <div className="bg-slate-950 p-6 rounded-3xl border border-slate-800 flex flex-col items-center relative overflow-hidden min-h-[380px] justify-center gap-4">
              <div className="text-xs font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5 self-start">
                <Compass className="w-4 h-4 text-emerald-400" />
                Orientação GPS Real (Heading)
              </div>

              <div className="relative w-64 h-64 rounded-full border-2 border-slate-700 flex items-center justify-center my-2">
                <span className="absolute top-2 text-[11px] font-black text-slate-400">N</span>
                <span className="absolute bottom-2 text-[11px] font-black text-slate-400">S</span>
                <span className="absolute left-3 text-[11px] font-black text-slate-400">O</span>
                <span className="absolute right-3 text-[11px] font-black text-slate-400">L</span>
                <div className="absolute w-44 h-44 rounded-full border border-slate-800" />

                <div
                  className="w-20 h-36 bg-blue-600/90 border-2 border-white rounded-2xl shadow-2xl flex flex-col items-center justify-between p-2 relative z-10 transition-transform duration-500"
                  style={{ transform: `rotate(${heading ?? 0}deg)` }}
                >
                  <div className="w-12 h-6 bg-slate-950/80 rounded-t-lg border border-blue-300/60" />
                  <span className="text-[10px] font-black text-white tracking-wider uppercase text-center">
                    {vehicle.name.slice(0, 8)}
                  </span>
                  <div className="w-12 h-5 bg-slate-950/80 rounded-b-lg border border-blue-300/60" />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 w-full max-w-xl text-center text-xs">
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-2.5">
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Direção</span>
                  <strong className="text-blue-400 font-mono">{heading !== null ? `${heading}°` : 'N/D'}</strong>
                </div>
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-2.5">
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Velocidade</span>
                  <strong className="text-white font-mono">{vehicle.status === 'Offline' ? '0 km/h' : `${Math.round(vehicle.speed || 0)} km/h`}</strong>
                </div>
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-2.5">
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Satélites</span>
                  <strong className="text-emerald-400 font-mono">{satellites !== null ? satellites : 'N/D'}</strong>
                </div>
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-2.5">
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">HDOP</span>
                  <strong className="text-slate-200 font-mono">{hdop !== null ? hdop.toFixed(2) : 'N/D'}</strong>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
