import {actionLabel,minuteText,phaseLabel,relabelReasonLabel,scopeLabel} from './labels.js';

function cell(value) {
  const string=String(value);
  const safe=/^[=+\-@\t\r]/.test(string) ? "'"+string : string;
  return '"'+safe.replaceAll('"','""')+'"';
}

export function receiptCsv(report,spec) {
  const station=spec.stations.get(report.station);
  const rows=[
    ['交接凭证',report.number,'登记序号',report.revision],
    ['经手站点',station.label,'实际办理时间',minuteText(report.at)],
    [],
    ['货单','扫描标签','动作','航段','原因','原阶段','当前阶段','责任方','货态版本','换标新号','旧标接收范围'],
  ];
  for (const entry of report.events) {
    rows.push([entry.id,entry.barcode,actionLabel[entry.action],entry.leg,
      entry.action==='relabel' ? relabelReasonLabel[entry.reason] ?? entry.reason : entry.reason,
      phaseLabel[entry.before.phase],phaseLabel[entry.after.phase],entry.after.custodian,entry.after.revision,
      entry.replacement || '—',entry.scope ? scopeLabel[entry.scope] : '—']);
  }
  return '﻿'+rows.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
}
