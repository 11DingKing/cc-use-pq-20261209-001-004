export function minuteText(value) {
  const day=Math.floor(value/1440)+1;
  const hour=Math.floor((value%1440)/60).toString().padStart(2,'0');
  const minutes=(value%60).toString().padStart(2,'0');
  return '第'+day+'日 '+hour+':'+minutes+' UTC';
}

export const phaseLabel=Object.freeze({waiting:'待装机',airborne:'已交运',arrived:'中转已收',
  held:'暂停办理',finished:'到站结清'});
export const actionLabel=Object.freeze({load:'装机交运',receive:'到站接收',hold:'转暂停',
  relabel:'换标办理',release:'复核解封'});
export const kindLabel=Object.freeze({standard:'普货',cool:'温控',priority:'优先'});
export const scopeLabel=Object.freeze({leg:'本航段到站接收有效',none:'旧标已停用'});
export const relabelReasonLabel=Object.freeze({damage:'标签污损',document:'单据复核'});
