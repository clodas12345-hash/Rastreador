import React, { useState, useEffect } from 'react';
import { Vehicle } from '../types';
import { 
  ArrowLeft, ShieldAlert, Activity, Gauge, Clock, 
  FileText, Download, Printer, AlertTriangle, CheckCircle2, 
  Sparkles, MapPin, Zap, RefreshCw, ShieldCheck
} from 'lucide-react';
import { collection, doc } from 'firebase/firestore';
import { safeOnSnapshot, safeDeleteDoc } from '../utils/firestoreWrapper';
import { db, isFirestoreEnabled } from '../lib/firebase';

export interface CrashEvent {
  id: string;
  vehicleId: string;
  vehicleName: string;
  licensePlate: string;
  timestamp: string;
  lat: number;
  lng: number;
  impactSpeed: number; // km/h no momento
  maxGForce: number; // Força G de desaceleração (ex: 1.8g)
  severity: 'moderada' | 'grave' | 'critica';
  driverName?: string;
  weatherCondition?: string;
  telemetrySeconds: Array<{
    second: number; // -10s a +10s
    speed: number;
    gForce: number;
    batteryVoltage: number;
  }>;
}

interface CaixaPretaModuleProps {
  vehicles: Vehicle[];
  onBackToMap?: () => void;
  showToast?: (msg: string) => void;
}

export default function CaixaPretaModule({
  vehicles,
  onBackToMap,
  showToast
}: CaixaPretaModuleProps) {
  const [events, setEvents] = useState<CrashEvent[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<CrashEvent | null>(null);

  // Carregar eventos reais de sinistro do Firestore e purgar mocks legados
  useEffect(() => {
    const unsubscribe = safeOnSnapshot(collection(db, 'crash_events'), (snapshot) => {
      const list: CrashEvent[] = snapshot.docs.map((docSnap: any) => ({
        id: docSnap.id,
        ...docSnap.data()
      } as CrashEvent));

      // Expurgar dados mock de testes passados se existirem
      const realEvents: CrashEvent[] = [];
      list.forEach(evt => {
        const isMock = evt.id === 'crash-101' || 
          evt.id === 'crash-102' || 
          (evt.driverName && (evt.driverName.toLowerCase().includes('carlos eduardo') || evt.driverName.toLowerCase().includes('roberto alencar')));

        if (isMock) {
          safeDeleteDoc(doc(db, 'crash_events', evt.id)).catch(() => {});
        } else {
          realEvents.push(evt);
        }
      });

      setEvents(realEvents);
      if (realEvents.length > 0) {
        setSelectedEvent(realEvents[0]);
      } else {
        setSelectedEvent(null);
      }
    }, (error) => {
      console.warn('Crash events fetch warning:', error);
      setEvents([]);
      setSelectedEvent(null);
    });

    return () => unsubscribe();
  }, []);

  const handlePrintLaudo = () => {
    window.print();
  };

  return (
    <div className="flex-1 bg-gray-50 flex flex-col h-full overflow-y-auto">
      <div className="p-4 sm:p-6 max-w-6xl mx-auto w-full space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-4 sm:p-5 rounded-2xl border border-gray-200 shadow-sm">
          <div className="flex items-center gap-3">
            {onBackToMap && (
              <button 
                onClick={onBackToMap}
                className="p-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors cursor-pointer"
                title="Voltar ao Mapa"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
            <div>
              <h1 className="text-xl sm:text-2xl font-black text-gray-900 flex items-center gap-2">
                <ShieldAlert className="w-6 h-6 text-red-600" />
                Caixa Preta & Reconstrução Pericial de Sinistros
              </h1>
              <p className="text-xs sm:text-sm text-gray-500 font-medium">
                Laudo pericial de impacto com telemetria segundo a segundo pré e pós-colisão
              </p>
            </div>
          </div>

          {events.length > 0 && (
            <button
              onClick={handlePrintLaudo}
              className="flex items-center gap-2 bg-slate-900 hover:bg-black text-white font-bold px-4 py-2.5 rounded-xl text-xs transition-all shadow-sm cursor-pointer whitespace-nowrap self-start sm:self-auto"
            >
              <Printer className="w-4 h-4" />
              Imprimir Laudo Pericial (PDF)
            </button>
          )}
        </div>

        {/* Status do Sistema: Nenhum Sinistro Detectado */}
        {events.length === 0 ? (
          <div className="space-y-6">
            {!isFirestoreEnabled && (
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-center gap-3 text-amber-900 text-xs font-medium">
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                <span>
                  <strong>Preview conectado somente ao Flespi:</strong> os registros históricos de colisões salvos na nuvem (Firestore) ficam desativados no navegador e sincronizam apenas no APK. Abaixo exibimos somente o status real atual dos rastreadores via Flespi.
                </span>
              </div>
            )}

            <div className="bg-gradient-to-r from-slate-900 via-slate-900 to-indigo-950 text-white p-6 sm:p-8 rounded-3xl shadow-xl border border-slate-700/60 relative overflow-hidden">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-700/60 pb-5 mb-5">
                <div className="flex items-center gap-3">
                  <div className="p-3.5 bg-slate-800 text-slate-200 border border-slate-700 rounded-2xl">
                    <ShieldCheck className="w-8 h-8" />
                  </div>
                  <div>
                    <span className="text-xs font-bold uppercase tracking-widest text-slate-300 bg-slate-800 px-3 py-0.5 rounded-full border border-slate-700 inline-block mb-1">
                      {isFirestoreEnabled ? 'MONITORAMENTO DE EVENTOS' : 'PREVIEW • SEM HISTÓRICO DA NUVEM'}
                    </span>
                    <h2 className="text-xl sm:text-2xl font-black text-white">
                      Nenhum Evento de Impacto Registrado
                    </h2>
                    <p className="text-xs text-slate-300 mt-0.5">
                      {isFirestoreEnabled
                        ? 'Nenhum sinistro gravado no Firestore até o momento. Os rastreadores Coban/TK303G enviam apenas telemetria GPS/ignição/energia padrão via Flespi.'
                        : 'Sem consulta à nuvem (Firestore) no preview. Veja abaixo o status real atual de conexão e velocidade de cada veículo no Flespi.'}
                    </p>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <span className="text-[10px] text-slate-400 font-bold uppercase block">Eventos Gravados</span>
                  <span className="text-sm font-black font-mono text-slate-200 bg-slate-800 border border-slate-700 px-3 py-1.5 rounded-xl inline-block mt-1">
                    {isFirestoreEnabled ? '0 sinistros' : 'Nuvem Off no Preview'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="bg-slate-800/70 p-4 rounded-2xl border border-slate-700">
                  <span className="text-[10px] text-emerald-400 font-bold uppercase block mb-1">Registro de Sinistros</span>
                  <p className="text-xs text-slate-300">
                    Eventos de colisão aparecem aqui apenas quando gravados na coleção de sinistros no Firestore, sem valores simulados.
                  </p>
                </div>

                <div className="bg-slate-800/70 p-4 rounded-2xl border border-slate-700">
                  <span className="text-[10px] text-blue-400 font-bold uppercase block mb-1">Telemetria Real Flespi</span>
                  <p className="text-xs text-slate-300">
                    Velocidade, bateria, ignição e coordenadas exibidas na lista abaixo vêm diretamente dos pacotes reais recebidos via Flespi.
                  </p>
                </div>

                <div className="bg-slate-800/70 p-4 rounded-2xl border border-slate-700">
                  <span className="text-[10px] text-purple-400 font-bold uppercase block mb-1">Sensor G-Force / Choque</span>
                  <p className="text-xs text-slate-300">
                    Só é exibido quando o hardware do rastreador envia esse parâmetro explicitamente; caso contrário permanece marcado como N/D.
                  </p>
                </div>
              </div>
            </div>

            {/* Veículos Monitorados em Tempo Real */}
            <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
              <h3 className="text-base font-extrabold text-gray-900 mb-1 flex items-center gap-2">
                <Activity className="w-5 h-5 text-emerald-600" />
                <span>Status Real dos Veículos no Flespi</span>
              </h3>
              <p className="text-xs text-gray-500 mb-4">
                Conectividade e velocidade reais reportadas pelos rastreadores (sem sensores G-Force simulados)
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {vehicles.map(v => {
                  const isOffline = v.status === 'Offline' || v.status === 'NoBattery';
                  return (
                    <div key={v.id} className="p-4 rounded-2xl border border-gray-200 bg-gray-50/70 flex items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <strong className="text-sm text-gray-900 font-black">{v.name}</strong>
                          <span className="text-xs font-mono text-gray-500 bg-white border border-gray-200 px-2 py-0.5 rounded">
                            {v.licensePlate || 'Sem placa'}
                          </span>
                        </div>
                        <span className="text-xs text-gray-500 font-mono block mt-1">
                          IMEI: {v.trackerNumber || 'N/D'} • Velocidade: {Math.round(v.speed || 0)} km/h
                        </span>
                      </div>

                      <div className="text-right shrink-0">
                        <span className={`text-[10px] font-bold uppercase border px-2 py-1 rounded-lg block ${
                          isOffline
                            ? 'text-red-700 bg-red-100 border-red-200'
                            : 'text-emerald-700 bg-emerald-100 border-emerald-200'
                        }`}>
                          {v.status === 'NoBattery' ? 'Sem Bateria' : isOffline ? 'Offline / Sem Sinal' : 'Flespi Conectado'}
                        </span>
                        <span className="text-[10px] text-gray-500 font-medium block mt-1">
                          G-Force: N/D (sem pacote)
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          selectedEvent && (
            <>
              {/* Selected Event Laudo Banner */}
              <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white p-6 rounded-3xl shadow-xl border border-slate-700 relative overflow-hidden">
                <div className="flex items-start justify-between border-b border-slate-700 pb-4 mb-4">
                  <div>
                    <span className="text-xs font-bold uppercase tracking-widest text-red-400 bg-red-500/20 px-3 py-1 rounded-full border border-red-500/30 inline-block mb-2">
                      🚨 REGISTRO DE IMPACTO DETECTADO
                    </span>
                    <h2 className="text-2xl font-black text-white flex items-center gap-2">
                      {selectedEvent.vehicleName}
                      <span className="text-xs font-mono text-slate-300 font-normal bg-slate-800 px-2 py-0.5 rounded">
                        {selectedEvent.licensePlate}
                      </span>
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Data do Sinistro: <strong className="text-slate-200">{selectedEvent.timestamp}</strong> • Condutor: <strong className="text-slate-200">{selectedEvent.driverName || 'Não informado'}</strong>
                    </p>
                  </div>

                  <div className="text-right">
                    <span className="text-[10px] text-slate-400 font-bold uppercase block">Pico de Força G</span>
                    <span className="text-3xl font-black font-mono text-red-400">{selectedEvent.maxGForce}g</span>
                  </div>
                </div>

                {/* Grid de Dados da Perícia */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="bg-slate-800/80 p-3.5 rounded-2xl border border-slate-700">
                    <span className="text-[10px] text-slate-400 font-bold uppercase block mb-1">Velocidade Pré-Impacto</span>
                    <span className="text-xl font-black text-white font-mono">{selectedEvent.impactSpeed} km/h</span>
                  </div>

                  <div className="bg-slate-800/80 p-3.5 rounded-2xl border border-slate-700">
                    <span className="text-[10px] text-slate-400 font-bold uppercase block mb-1">Gravidade Estimada</span>
                    <span className="text-base font-black uppercase text-red-400">{selectedEvent.severity}</span>
                  </div>

                  <div className="bg-slate-800/80 p-3.5 rounded-2xl border border-slate-700">
                    <span className="text-[10px] text-slate-400 font-bold uppercase block mb-1">Condição Climática</span>
                    <span className="text-xs font-bold text-slate-200 truncate block">{selectedEvent.weatherCondition || 'Não informada'}</span>
                  </div>

                  <div className="bg-slate-800/80 p-3.5 rounded-2xl border border-slate-700">
                    <span className="text-[10px] text-slate-400 font-bold uppercase block mb-1">Coordenadas GPS</span>
                    <span className="text-xs font-mono text-slate-300 font-bold">
                      {selectedEvent.lat.toFixed(4)}, {selectedEvent.lng.toFixed(4)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Telemetry Timeline Seconds Graphic */}
              <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
                <h3 className="text-base font-extrabold text-gray-900 mb-1 flex items-center gap-2">
                  <Activity className="w-5 h-5 text-red-600" />
                  <span>Reconstrução Telemétrica Segundo a Segundo (Caixa Preta)</span>
                </h3>
                <p className="text-xs text-gray-500 mb-4">
                  Curva de desaceleração e variações telemétricas no instante da colisão
                </p>

                <div className="grid grid-cols-3 sm:grid-cols-9 gap-2">
                  {selectedEvent.telemetrySeconds?.map((sec, idx) => (
                    <div 
                      key={idx}
                      className={`p-2.5 rounded-xl border text-center transition-all ${
                        sec.gForce >= 1.0 ? 'bg-red-50 border-red-300 ring-2 ring-red-400/30' : 'bg-gray-50 border-gray-200'
                      }`}
                    >
                      <span className="text-[10px] font-bold text-gray-400 block mb-1 font-mono">
                        {sec.second === 0 ? '💥 IMPACTO' : `${sec.second > 0 ? '+' : ''}${sec.second}s`}
                      </span>
                      <span className="text-sm font-black font-mono block text-gray-900">{sec.speed} km/h</span>
                      <span className={`text-[10px] font-bold block ${sec.gForce >= 1.0 ? 'text-red-600' : 'text-gray-500'}`}>
                        {sec.gForce}g
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Event Selector Table */}
              <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
                <h3 className="text-base font-extrabold text-gray-900 mb-3">
                  Ocorrências de Colisão Registradas
                </h3>

                <div className="space-y-2">
                  {events.map(evt => (
                    <div
                      key={evt.id}
                      onClick={() => setSelectedEvent(evt)}
                      className={`p-3.5 rounded-xl border flex items-center justify-between cursor-pointer transition-all ${
                        selectedEvent.id === evt.id ? 'bg-red-50 border-red-400 ring-2 ring-red-300/40' : 'bg-gray-50 border-gray-200 hover:border-gray-300'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <div className="p-2.5 bg-red-100 text-red-600 rounded-xl font-bold">🚨</div>
                        <div>
                          <strong className="text-sm text-gray-900 block">{evt.vehicleName} ({evt.licensePlate})</strong>
                          <span className="text-xs text-gray-500 font-mono">{evt.timestamp} • {evt.impactSpeed} km/h • {evt.maxGForce}g</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white font-bold text-xs rounded-lg shadow-sm transition-all"
                      >
                        Ver Laudo
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )
        )}
      </div>
    </div>
  );
}
