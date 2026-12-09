import {kindLabel,phaseLabel} from './labels.js';
import {code,integer,kinds,phases,requireCargo} from './schema.js';
import {effectiveLeg} from './handoff.js';

function counters() {
  return {waiting:0,airborne:0,arrived:0,held:0,finished:0};
}

export function options(spec) {
  return {stations:[...spec.stations.values()],kinds:kinds.map(id=>({id,label:kindLabel[id]})),
    phases:phases.map(id=>({id,label:phaseLabel[id]}))};
}

export function summarize(spec,state) {
  return {
    revision:state.revision,total:spec.shipments.size,activity:state.editions.size,
    stations:[...spec.stations.values()].map(station=>({...station})),
  };
}

function matches(row,kind,phase,station,term) {
  if (phase && row.phase!==phase || kind && row.kind!==kind) return false;
  if (station && row.pending!==station) return false;
  return !term || row.search.some(value=>value.includes(term));
}

export function queue(spec,state,query={}) {
  const {station='',kind='',phase='',term=''}=query;
  requireCargo(!station || spec.stations.has(station),'STATION','站点不存在',404);
  requireCargo((!kind || kinds.includes(kind)) && (!phase || phases.includes(phase)) &&
    term.length<=60,'FILTER','队列筛选条件不存在');
  const normalized=term.normalize('NFKC').trim().toLowerCase();
  const rows=[];
  const stats=counters();
  for (const row of state.rows.values()) {
    const item=spec.shipments.get(row.id);
    const leg=effectiveLeg(spec,row);
    const pending=row.phase==='airborne' ? leg.to : row.custodian;
    // 普通队列只下发当前标签；旧号仅参与快速检索，完整别名历史留在货件详情。
    const search=[row.id,item.title,row.label,
      ...row.retired.map(entry=>entry.barcode)].map(value=>value.toLowerCase());
    const result={id:row.id,barcode:row.label,title:item.title,kind:item.kind,
      pieces:item.pieces,phase:row.phase,leg:leg.id,pending,revision:row.revision,
      relabeled:row.retired.length>0,search};
    if (!matches(result,kind,phase,station,normalized)) continue;
    delete result.search;
    rows.push(result);
    stats[row.phase]++;
  }
  rows.sort((a,b)=>a.id.localeCompare(b.id));
  return {revision:state.revision,rows,stats};
}

export function cargoDetail(spec,state,id) {
  const shipment=spec.shipments.get(code(id,'货单编号'));
  requireCargo(shipment,'UNKNOWN_CARGO','该票货单不存在',404);
  const row=state.rows.get(id);
  const editions=[];
  for (const report of state.editions.values()) {
    const selected=report.events.find(event=>event.id===row.id);
    if (!selected) continue;
    const {before,after,...facts}=selected;
    editions.push({number:report.number,...facts,was:before.phase,now:after.phase,revision:after.revision});
  }
  // 长期编号（货单 id/ref）保持不变，标签别名历史只在详情与正式凭证中核对。
  const aliases=[...row.retired].reverse().map(entry=>({...entry}));
  return {shipment,position:row,activeLabel:row.label,aliases,trail:editions,
    globalRevision:state.revision,legs:shipment.legs.map(key=>spec.legs.get(key))};
}

export function journal(spec,state,station,limit) {
  requireCargo(!station || spec.stations.has(station),'STATION','站点不存在',404);
  integer(limit,1,100,'凭证件数');
  return [...state.editions.values()].reverse().filter(report=>!station || report.station===station).slice(0,limit)
    .map(({number,revision,station,at,events})=>({number,revision,station,at,count:events.length}));
}
