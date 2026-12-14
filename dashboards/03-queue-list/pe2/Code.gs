/**
 * Queue List · Inbound — Web App (Apps Script)
 * Planilha: "Queue list PE2"
 *   Inbound Queue List] -> fila de veículos (mesmos campos da API SPX inbound queue list)
 * Cada item da fila vira uma "viagem": chegada = entrada na fila, status pelo queue_status.
 * Origem / saída / TOs para cá / pacotes: colunas lh_* que a base acrescenta na Inbound Queue List.
 * TOs descarregadas: aba received da base (received_lh_trip), lida por gatilho de 5 min (atualizarRecebidas).
 */

const CONFIG = {
  SHEET_ID:  '1T3zq6DtiF--pZjeYFzSo9i-EDEBXIN0yx8VcxsMcXZY',
  UNIDADE:   'PE2',
  ABA_QUEUE: 'Inbound Queue List',
  ATIVOS:    [1, 2, 3, 5],   // queue_status na fila; 4 = liberado (já saiu)
  CACHE_SEG: 600,            // validade do cache; o gatilho renova a cada 1 min
  DB_ID:     '1T3zq6DtiF--pZjeYFzSo9i-EDEBXIN0yx8VcxsMcXZY',   // [DB] - Bases SPX PE2: aba received (TOs recebidas por LT)
  ABA_REC:   'received',
  ABA_TRANSITO: 'LH Transito',   // base: LTs vindo para cá (worker)
};

function doGet(e) {
  if (e && e.parameter && e.parameter.diag === 'rec') {
    const t0 = Date.now(); let out;
    try { const r = recebidasCache_(); out = 'lido em ' + (r.lidoEm ? new Date(r.lidoEm).toLocaleString('pt-BR') : '—') + ' | '; out += 'LTs: ' + Object.keys(r.porLT).length + ' | itens lista: ' + Object.keys(r.porLT).reduce((a, k) => a + ((r.porLT[k].l || []).length), 0) + ' | placas sem LT: ' + Object.keys(r.semLT).length + ' | ' + (r.erro || 'ok') + ' | exemplo: ' + JSON.stringify(Object.keys(r.porLT).slice(0, 5).map(k => [k, r.porLT[k].tos])); }
    catch (err) { out = 'ERRO ' + err; }
    return HtmlService.createHtmlOutput('<pre style="font:16px monospace;color:#000;background:#fff;padding:12px">' + (out + ' | ' + (Date.now() - t0) + 'ms').replace(/</g, '&lt;') + '</pre>');
  }
  garantirGatilho_();
  const t = HtmlService.createTemplateFromFile('Index');
  t.unidade = CONFIG.UNIDADE;
  return t.evaluate()
    .setTitle('Queue List · Inbound · ' + CONFIG.UNIDADE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** Usado no Index.html: <?!= include('Styles'); ?> / <?!= include('JavaScript'); ?> */
function include(nome) {
  return HtmlService.createHtmlOutputFromFile(nome).getContent();
}

function planilha_() {
  return SpreadsheetApp.openById(CONFIG.SHEET_ID);
}

// ═══════════════════════════════════════════════════════════════
//  CACHE  (o painel lê daqui; o gatilho aquecerCache renova a cada 1 min)
// ═══════════════════════════════════════════════════════════════
const MONTADORES = {
  queue2: () => montarQueue_(),   // chave renomeada para forçar remontagem após mudar o formato
};

function getQueueData() { return doCache_('queue2'); }

function doCache_(chave) {
  const hit = lerCache_(chave);
  if (hit) return hit;
  try {
    const json = MONTADORES[chave]();
    gravarCache_(chave, json); gravarCache_(chave + '_bak', json);
    return json;
  } catch (e) {
    // planilha recarregando o import: devolve a última versão boa (até 6 h)
    return lerCache_(chave + '_bak') || JSON.stringify({ error: String(e.message || e) });
  }
}

/** Gatilho de tempo: relê a planilha e deixa tudo pronto no cache. */
function aquecerCache() {
  Object.keys(MONTADORES).forEach(k => {
    try { const json = MONTADORES[k](); gravarCache_(k, json); gravarCache_(k + '_bak', json); }
    catch (e) { console.warn('aquecerCache ' + k + ': ' + e); }   // falhou: o cache anterior continua valendo
  });
}

// O CacheService aceita até 100 KB por chave: o JSON vai compactado (gzip + base64) e fatiado.
const CACHE_PREFIXO = 'queue_v3_';
const CACHE_FATIA = 90000;

function lerCache_(chave) {
  try {
    const cache = CacheService.getScriptCache();
    const base = CACHE_PREFIXO + chave;
    const n = Number(cache.get(base + '_n'));
    if (!n) return null;
    const chaves = [];
    for (let i = 0; i < n; i++) chaves.push(base + '_' + i);
    const partes = cache.getAll(chaves);
    if (Object.keys(partes).length !== n) return null;
    const b64 = chaves.map(k => partes[k]).join('');
    const blob = Utilities.newBlob(Utilities.base64Decode(b64), 'application/x-gzip');
    return Utilities.ungzip(blob).getDataAsString('UTF-8');
  } catch (e) {
    return null;
  }
}

function gravarCache_(chave, json) {
  try {
    const base = CACHE_PREFIXO + chave;
    const b64 = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(json, 'application/json')).getBytes());
    const itens = {};
    let n = 0;
    for (let i = 0; i < b64.length; i += CACHE_FATIA) itens[base + '_' + n++] = b64.substr(i, CACHE_FATIA);
    itens[base + '_n'] = String(n);
    CacheService.getScriptCache().putAll(itens, (chave === 'rec' || /_bak$/.test(chave)) ? 21600 : CONFIG.CACHE_SEG);
    return '';
  } catch (e) {
    console.warn('Cache não gravado (' + chave + '): ' + e);
    return String(e);
  }
}

function garantirGatilho_() {
  try {
    const existe = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'aquecerCache');
    if (!existe) ScriptApp.newTrigger('aquecerCache').timeBased().everyMinutes(1).create();
    const temRec = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'atualizarRecebidas');
    if (!temRec) ScriptApp.newTrigger('atualizarRecebidas').timeBased().everyMinutes(5).create();
  } catch (e) {
    console.warn('Gatilho não criado: ' + e);
  }
}

// ═══════════════════════════════════════════════════════════════
//  LEITURA DA PLANILHA
// ═══════════════════════════════════════════════════════════════

/**
 * Equivalente a /api/queue + /api/trips:
 * { queue: { list: [item da fila no formato da API] }, trips: { fetchedAt, list: [] } }
 * A trips fica vazia; o painel monta as viagens a partir da fila (itens "queue-only").
 */
function montarQueue_() {
  const ss = planilha_();
  const sh = ss.getSheetByName(CONFIG.ABA_QUEUE);
  if (!sh) return JSON.stringify({ error: 'Aba "' + CONFIG.ABA_QUEUE + '" não encontrada' });
  const values = sh.getDataRange().getDisplayValues();
  const head = values[0].map(h => String(h).trim());
  const col = k => head.indexOf(k);
  // Import recarregando (#REF!/Loading...) ou aba vazia: não monta uma fila vazia por engano
  if (col('queue_id') < 0 && col('queue_number') < 0) throw new Error('Aba da fila sem cabeçalho (import recarregando)');
  const tz = ss.getSpreadsheetTimeZone();

  // Carimbo "Atualizado: dd/MM/yyyy HH:mm:ss" no cabeçalho; sem ele, usa a hora da leitura
  const carimbo = head.map(h => /Atualizado:\s*(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2}:\d{2})/.exec(h)).find(Boolean);
  const fetchedAt = carimbo
    ? carimbo[3] + '-' + carimbo[2] + '-' + carimbo[1] + 'T' + carimbo[4] + offset_(tz)
    : new Date().toISOString();

  const v = (r, k) => col(k) < 0 ? '' : String(r[col(k)] || '').trim();
  const n = (r, k) => Number(v(r, k)) || 0;

  // A aba guarda o histórico: a mesma fila pode aparecer mais de uma vez; vale a entrada mais recente
  const porFila = {};
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    const id = v(r, 'queue_id') || v(r, 'queue_number');
    if (!id) continue;
    const entrada = epochSeg_(v(r, 'add_to_queue_time'), tz) || 0;
    if (porFila[id] && porFila[id].entrada >= entrada) continue;
    porFila[id] = { r: r, entrada: entrada };
  }

  const rec = recebidasCache_();
  const fmMapa = lerFMTrip_(ss, tz);
  const list = [];
  Object.keys(porFila).forEach(id => {
    const r = porFila[id].r;
    const status = n(r, 'queue_status');
    if (CONFIG.ATIVOS.indexOf(status) < 0) return;
    const entrada = porFila[id].entrada;
    const desc = descarregadas_(rec, v(r, 'lh_trip_number'), v(r, 'vehicle_number'), entrada);
    // colunas lh_* da base (origem da LT e TOs que vieram para cá)
    const origemNome = v(r, 'lh_origem') || v(r, 'lh_primeira_origem');
    const fm = origemNome ? null : fmDe_(fmMapa, v(r, 'driver_id'), entrada);
    const primeira   = v(r, 'lh_primeira_origem');
    const saida      = epochSeg_(v(r, 'lh_origem_saida'), tz) || 0;
    const tosParaCa  = n(r, 'lh_tos_para_aqui');
    const tosDescBase = n(r, 'lh_tos_descarregadas');
    const pacotes    = n(r, 'lh_pacotes');
    const tosDesc    = Math.max(desc.tos, tosDescBase);
    const ts = k => epochSeg_(v(r, k), tz) || 0;   // horários da LT (vazio = ainda não aconteceu)
    list.push({
      queue_id:           v(r, 'queue_id'),
      queue_number:       v(r, 'queue_number'),
      queue_status:       status,
      waiting_time:       n(r, 'waiting_time'),
      on_hold_time:       n(r, 'on_hold_time'),
      order_quantity:     n(r, 'order_quantity'),
      assigned_dock_name: v(r, 'assigned_dock_name'),
      perfil: v(r, 'Perfil'),   // coluna Perfil da sheet
      occupied_dock_name: v(r, 'occupied_dock_name'),
      is_prioritized:     n(r, 'is_prioritized'),
      add_to_queue_time:  entrada,
      fm:                 fm,
      route_info: {
        lh_trip_number:    v(r, 'lh_trip_number'),
        trip_name:         v(r, 'lh_trip_name'),
        vehicle_number:    v(r, 'vehicle_number'),
        driver_name:       v(r, 'driver_name'),
        vehicle_type_name: v(r, 'vehicle_type_name'),
        agency_name:       v(r, 'agency'),
      },
      // Estação destino (aqui): chegada = entrada na fila; ocupando doca = descarregando (60), senão na fila (50)
      _trip_detail: {
        vehicle_type_name: v(r, 'vehicle_type_name'),
        agency_name:       v(r, 'agency'),
        pre_station_name:  origemNome || (fm ? 'FM · ' + (fm.grupo || fm.cluster) : ''),
        trip_station: (origemNome || saida || tosParaCa || ts('lh_inicio_carga') ? [{
          sequence_number:     1,
          station_name:        origemNome || '—',
          primeira_origem:     primeira && primeira !== origemNome ? primeira : '',
          trip_station_status: 0,
          ata:                 0,
          atd:                 saida,
          loading_time:        ts('lh_inicio_carga'),
          loaded_time:         ts('lh_fim_carga'),
          seal_time:           ts('lh_lacrado'),
          load_quantity:       tosParaCa,
          pacotes:             pacotes,
        }] : []).concat([{
          sequence_number:     2,
          station_name:        'SoC ' + CONFIG.UNIDADE,
          trip_station_status: status === 3 ? 60 : 50,
          ata:                 entrada,
          eta:                 0,
          atd:                 0,
          unload_quantity:     tosDesc,
          unload_last:         desc.ultima,
          unload_first:        desc.primeira,
          chegada:             ts('lh_chegada_aqui'),
          unseal_time:         ts('lh_deslacrado_aqui'),
          unloaded_time:       ts('lh_fim_descarga_aqui'),
        }]),
      },
    });
  });

  // veículos que saíram da origem e ainda não chegaram: entram na mesma tabela com status Trânsito
  const naFila = {};
  list.forEach(q => { if (q.route_info.lh_trip_number) naFila[q.route_info.lh_trip_number] = 1; });
  lerTransito_(tz, naFila).forEach(t => list.push(t));
  return JSON.stringify({
    queue: { list: list },
    trips: { fetchedAt: fetchedAt, list: [] },
    descarregados: montarDescarregados_(ss, porFila, v, n, tz, fmMapa),
  });
}

/**
 * Aba received da base: uma linha por TO recebida. received_lh_trip diz de qual LT ela desceu.
 * Devolve { porLT: { LT: {tos, ultima, l: [[t, TO, operador, peso_g]]} }, semLT: { placa: [[t, TO, operador, peso_g]]} }
 * (semLT = TOs sem LT, ligadas ao veículo pela placa). As listas guardam só as últimas 48 h.
 */
function lerRecebidas_(tz, diag) {
  const vazio = { porLT: {}, semLT: {} };
  try {
    const sh = SpreadsheetApp.openById(CONFIG.DB_ID).getSheetByName(CONFIG.ABA_REC);
    if (!sh) return vazio;
    const last = sh.getLastRow(), lastCol = sh.getLastColumn();
    if (last < 2) return vazio;
    const head = sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0].map(h => String(h).trim());
    const ix = k => head.indexOf(k);
    const iLT = ix('received_lh_trip'), iT = ix('received_lh_time'), iPl = ix('received_vehicle_number');
    if (iLT < 0 || iPl < 0) { vazio.erro = 'sem colunas received_* (' + lastCol + ' colunas)'; return vazio; }   // base ainda sem as colunas
    // dois blocos: o começo da aba (to_number, ctime, operator, weight) e as colunas received_*
    const cA = [ix('to_number'), ix('ctime'), ix('operator'), ix('weight')];
    const fimA = Math.max.apply(null, cA.concat([0]));
    const blocoA = sh.getRange(2, 1, last - 1, fimA + 1).getValues();
    const ini = Math.min(iLT, iT < 0 ? iLT : iT, iPl), fim = Math.max(iLT, iT, iPl);
    const blocoB = sh.getRange(2, ini + 1, last - 1, fim - ini + 1).getValues();
    const seg = x => x instanceof Date ? Math.floor(x.getTime() / 1000) : epochSeg_(x, tz);
    const pega = (r, i) => i < 0 ? '' : r[i];
    const corte = Math.floor(Date.now() / 1000) - 2 * 86400;   // lista das TOs: só as das últimas 48 h
    const out = { porLT: {}, semLT: {} };
    blocoB.forEach((r, i) => {
      const a = blocoA[i];
      const lt = String(r[iLT - ini] || '').trim(), placa = String(r[iPl - ini] || '').trim().toUpperCase();
      const t = seg(iT >= 0 ? r[iT - ini] : '') || seg(pega(a, cA[1])) || 0;
      const item = [t, String(pega(a, cA[0]) || '').trim(), String(pega(a, cA[2]) || '').replace(/^\[[^\]]*\]\s*/, '').trim(), Number(pega(a, cA[3])) || 0];
      if (lt) {
        const o = out.porLT[lt] || (out.porLT[lt] = { tos: 0, ultima: 0, primeira: 0, l: [] });
        o.tos++; if (t > o.ultima) o.ultima = t; if (t && (!o.primeira || t < o.primeira)) o.primeira = t;
        if (t >= corte || !t) o.l.push(item);
      } else if (placa && t >= corte) {
        (out.semLT[placa] = out.semLT[placa] || []).push(item);
      }
    });
    return out;
  } catch (e) {
    console.warn('received não lida: ' + e);
    vazio.erro = 'ERRO ' + e;
    return vazio;
  }
}

/**
 * Gatilho de 5 min: a aba received é grande (dezenas de milhares de linhas, ~1 min para ler), então ela é lida
 * fora do caminho do painel e o resultado fica no cache (o painel só consulta o cache).
 */
function atualizarRecebidas() {
  const tz = planilha_().getSpreadsheetTimeZone();
  const r = lerRecebidas_(tz);
  if (r.erro && !Object.keys(r.porLT).length) { console.warn('received: ' + r.erro); return; }
  r.lidoEm = Date.now();
  const json = JSON.stringify(r);
  const errCache = gravarCache_('rec', json);
  r.tamanho = json.length; r.errCache = errCache;
  aquecerCache();                                                  // já deixa o painel com os números novos
  return r;
}

function recebidasCache_() {
  const hit = lerCache_('rec');
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  return { porLT: {}, semLT: {} };
}



/**
 * Veículos já descarregados no dia operacional (06:00 → 06:00), da própria planilha da Queue List:
 * filas liberadas (queue_status 4); fim = lh_fim_descarga_aqui ou o Release do log (aba Stage IN),
 * de onde vem também a doca usada (Occupy). Mesmo formato dos itens da fila, para a mesma tabela.
 */
function montarDescarregados_(ss, porFila, v, n, tz, fmMapa) {
  const log = {};
  try {
    const sh = ss.getSheetByName('Stage IN');
    const L = sh ? sh.getDataRange().getDisplayValues() : [];
    const hd = (L[0] || []).map(x => String(x).trim()), c = k => hd.indexOf(k);
    L.slice(1).forEach(r => {
      const id = String(r[c('queue_id')] || '').trim(); if (!id) return;
      const o = log[id] || (log[id] = { release: 0, doca: '' });
      const acao = String(r[c('action')] || '').trim(), t = epochSeg_(r[c('update_time')], tz) || 0;
      if (acao === 'Release' && t > o.release) o.release = t;
      if (acao === 'Occupy' && r[c('occupied_dock_name')]) o.doca = String(r[c('occupied_dock_name')]).trim();
    });
  } catch (e) { console.warn('Stage IN não lida: ' + e); }
  const agora = new Date(), ini = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate(), 6, 0, 0);
  if (agora.getHours() < 6) ini.setDate(ini.getDate() - 1);
  const de = Math.floor(ini.getTime() / 1000), ate = de + 86400;
  const out = [];
  Object.keys(porFila).forEach(id => {
    const r = porFila[id].r;
    if (n(r, 'queue_status') !== 4) return;
    const lg = log[v(r, 'queue_id')] || {};
    const fim = epochSeg_(v(r, 'lh_fim_descarga_aqui'), tz) || lg.release || 0;
    if (!fim || fim < de || fim >= ate) return;
    const entrada = porFila[id].entrada;
    const origemNome = v(r, 'lh_origem') || v(r, 'lh_primeira_origem'), primeira = v(r, 'lh_primeira_origem');
    const fm = origemNome ? null : fmDe_(fmMapa || {}, v(r, 'driver_id'), entrada);
    const ts = k => epochSeg_(v(r, k), tz) || 0;
    out.push({
      queue_id: v(r, 'queue_id'), queue_number: v(r, 'queue_number'), queue_status: 4,
      waiting_time: n(r, 'waiting_time'), on_hold_time: 0,
      order_quantity: n(r, 'lh_pacotes') || n(r, 'order_quantity'),
      assigned_dock_name: v(r, 'assigned_dock_name'), perfil: v(r, 'Perfil'), occupied_dock_name: lg.doca || v(r, 'occupied_dock_name'),
      is_prioritized: 0, add_to_queue_time: entrada, descarregado: true, fm: fm,
      route_info: { lh_trip_number: v(r, 'lh_trip_number'), trip_name: v(r, 'lh_trip_name'), vehicle_number: v(r, 'vehicle_number'),
                    driver_name: v(r, 'driver_name'), vehicle_type_name: v(r, 'vehicle_type_name'), agency_name: v(r, 'agency') },
      _trip_detail: {
        vehicle_type_name: v(r, 'vehicle_type_name'), agency_name: v(r, 'agency'), pre_station_name: origemNome || (fm ? 'FM · ' + (fm.grupo || fm.cluster) : ''),
        trip_station: (origemNome ? [{
          sequence_number: 1, station_name: origemNome, primeira_origem: primeira && primeira !== origemNome ? primeira : '',
          trip_station_status: 0, ata: 0, atd: ts('lh_origem_saida'), loading_time: ts('lh_inicio_carga'),
          loaded_time: ts('lh_fim_carga'), seal_time: ts('lh_lacrado'), load_quantity: n(r, 'lh_tos_para_aqui'), pacotes: n(r, 'lh_pacotes'),
        }] : []).concat([{
          sequence_number: 2, station_name: 'SoC ' + CONFIG.UNIDADE, trip_station_status: 70,
          ata: entrada, eta: 0, atd: 0, unload_quantity: n(r, 'lh_tos_descarregadas'), unload_last: fim,
          chegada: ts('lh_chegada_aqui'), unseal_time: ts('lh_deslacrado_aqui'), unloaded_time: fim,
        }]),
      },
    });
  });
  out.sort((a, b) => b._trip_detail.trip_station[b._trip_detail.trip_station.length - 1].unloaded_time
                   - a._trip_detail.trip_station[a._trip_detail.trip_station.length - 1].unloaded_time);
  return out;
}

/**
 * Aba FMTrip (rotas de First Mile): indexa por driver_id. Cada veículo da fila sem LT é ligado à
 * viagem FM do mesmo motorista mais próxima da entrada na fila (até 24 h de distância).
 */
function lerFMTrip_(ss, tz) {
  const mapa = {};
  try {
    const sh = ss.getSheetByName('FMTrip');
    if (!sh) return mapa;
    const L = sh.getDataRange().getDisplayValues();
    const hd = (L[0] || []).map(x => String(x).trim()), c = k => hd.indexOf(k);
    const g = (r, k) => c(k) < 0 ? '' : String(r[c(k)] || '').trim();
    const t = (r, k) => epochSeg_(g(r, k), tz) || 0;
    const num = (r, k) => Number(g(r, k)) || 0;
    L.slice(1).forEach(r => {
      const id = g(r, 'driver_id'); if (!id) return;
      (mapa[id] = mapa[id] || []).push({
        trip_id: g(r, 'trip_id'), rota: g(r, 'route_display_name'), cluster: g(r, 'cluster_name'), grupo: g(r, 'route_group_name'),
        pickup: t(r, 'pickup_date'), saida_prevista: t(r, 'saida_prevista'), chegada_prevista: t(r, 'chegada_prevista'),
        primeira_coleta: t(r, 'primeira_coleta'), ultima_coleta: t(r, 'ultima_coleta'), chegou_soc: t(r, 'chegou_soc'),
        ultimo_inbound: t(r, 'ultimo_inbound'), paradas: num(r, 'paradas'), paradas_feitas: num(r, 'paradas_feitas'),
        pedidos: num(r, 'pedidos'), sellers: num(r, 'sellers'), sellers_aguardando: num(r, 'sellers_aguardando'),
        sellers_coletados: num(r, 'sellers_coletados'), pacotes: num(r, 'pacotes_coletados'),
      });
    });
  } catch (e) { console.warn('FMTrip não lida: ' + e); }
  return mapa;
}
function fmDe_(mapa, driverId, entrada) {
  const lista = mapa[String(driverId || '').trim()];
  if (!lista || !entrada) return null;
  let melhor = null, dist = 86400;
  lista.forEach(f => {
    const ref = f.chegou_soc || f.ultima_coleta || f.chegada_prevista || f.pickup;
    const d = Math.abs(ref - entrada);
    if (ref && d <= dist) { dist = d; melhor = f; }
  });
  return melhor;
}

/** TOs descarregadas do veículo: as da LT + as sem LT da mesma placa recebidas depois da entrada na fila. */
function descarregadas_(rec, lt, placa, entrada, comLista) {
  const o = (lt && rec.porLT[lt]) || { tos: 0, ultima: 0, primeira: 0, l: [] };
  let tos = o.tos, ultima = o.ultima, primeira = o.primeira || 0;
  // 1ª TO bipada: só conta bipes a partir da chegada (até 2 h antes de entrar na fila); bipes antigos da mesma LT ficam de fora
  if (entrada) {
    const piso = entrada - 7200;
    primeira = (o.l || []).reduce((m, x) => (x[0] >= piso && (!m || x[0] < m)) ? x[0] : m, 0);
  }
  const lista = comLista ? (o.l || []).slice() : null;
  (rec.semLT[String(placa || '').toUpperCase()] || []).forEach(x => {
    const t = Array.isArray(x) ? x[0] : x;
    if (entrada && t >= entrada) { tos++; if (t > ultima) ultima = t; if (t && (!primeira || t < primeira)) primeira = t; if (lista) lista.push(Array.isArray(x) ? x : [t, '', '', 0]); }
  });
  return { tos: tos, ultima: ultima, primeira: primeira, lista: lista };
}

/** Chamado pelo modal: TOs descarregadas daquele veículo, da mais recente para a mais antiga. */
function getTOsDescarregadas(lt, placa, entrada) {
  const d = descarregadas_(recebidasCache_(), lt, placa, Number(entrada) || 0, true);
  const lista = (d.lista || []).sort((a, b) => b[0] - a[0]);
  return JSON.stringify({ total: d.tos, lista: lista });
}


/**
 * Aba "LH Transito" da base (worker): LTs que já saíram da parada anterior e ainda não chegaram aqui.
 * Entram na tabela com status 40 (Trânsito). As que já estão na fila ficam de fora.
 */
function lerTransito_(tz, naFila) {
  try {
    const sh = SpreadsheetApp.openById(CONFIG.DB_ID).getSheetByName(CONFIG.ABA_TRANSITO);
    if (!sh || sh.getLastRow() < 2) return [];
    const v = sh.getDataRange().getDisplayValues();
    const head = v[0].map(h => String(h).trim()), c = k => head.indexOf(k);
    const g = (r, k) => c(k) < 0 ? '' : String(r[c(k)] || '').trim();
    const num = (r, k) => Number(g(r, k)) || 0;
    const out = [];
    v.slice(1).forEach(r => {
      const lt = g(r, 'lh_trip_number');
      if (!lt || naFila[lt]) return;
      const origem = g(r, 'lh_origem'), primeira = g(r, 'lh_primeira_origem');
      out.push({
        queue_id: '', queue_number: lt, queue_status: 0, waiting_time: 0, on_hold_time: 0,
        order_quantity: num(r, 'lh_pacotes'), assigned_dock_name: '', occupied_dock_name: '',
        is_prioritized: 0, add_to_queue_time: 0, em_transito: true,
        route_info: {
          lh_trip_number: lt, trip_name: g(r, 'trip_name'), vehicle_number: g(r, 'vehicle_number'),
          driver_name: g(r, 'driver_name'), vehicle_type_name: g(r, 'vehicle_type_name'), agency_name: g(r, 'agency_name'),
        },
        _trip_detail: {
          vehicle_type_name: g(r, 'vehicle_type_name'), agency_name: g(r, 'agency_name'), pre_station_name: origem || primeira,
          trip_station: [{
            sequence_number: 1, station_name: origem || primeira || '—',
            primeira_origem: primeira && primeira !== origem ? primeira : '',
            trip_station_status: 0, ata: 0, atd: epochSeg_(g(r, 'lh_origem_saida'), tz) || 0,
            load_quantity: num(r, 'lh_tos_para_aqui'), pacotes: num(r, 'lh_pacotes'),
          }, {
            sequence_number: 2, station_name: 'SoC ' + CONFIG.UNIDADE, trip_station_status: 40,
            ata: 0, eta: epochSeg_(g(r, 'lh_eta_aqui'), tz) || 0, atd: 0, unload_quantity: 0, unload_last: 0,
          }],
        },
      });
    });
    return out;
  } catch (e) {
    console.warn('LH Transito não lida: ' + e);
    return [];
  }
}

/** "yyyy-MM-dd HH:mm:ss" no fuso da planilha -> segundos Unix */
function epochSeg_(s, tz) {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(String(s || '').trim());
  if (!m) return null;
  return Math.floor(new Date(m[1] + 'T' + m[2] + offset_(tz)).getTime() / 1000);
}

function offset_(tz) {
  return Utilities.formatDate(new Date(), tz, 'XXX');
}
