import {getLocale,t} from './i18n.mjs';

const dates=(day,options)=>new Intl.DateTimeFormat(getLocale(),options).format(new Date(day+'T12:00:00'));
const formatNumber=value=>new Intl.NumberFormat(getLocale()).format(value);
function duration(seconds){
  if(seconds<60)return t('{0} 秒',formatNumber(seconds));
  const minutes=Math.floor(seconds/60);
  if(minutes<60)return t('{0} 分钟',formatNumber(minutes));
  return t('{0} 小时 {1} 分钟',formatNumber(Math.floor(minutes/60)),formatNumber(minutes%60));
}
const level=seconds=>seconds<=0?0:seconds<300?1:seconds<1800?2:seconds<3600?3:4;

export function configureReadingActivityTab(tab,signedIn){
  tab.hidden=!signedIn;return !!signedIn;
}
export function installReadingActivity(root,{loadSummary}={}){
  const doc=root.ownerDocument;
  const el=(tag,className,content)=>{const node=doc.createElement(tag);if(className)node.className=className;if(content!==undefined)node.textContent=content;return node;};
  const q=id=>root.querySelector('#'+id);
  const periods=[['week','本周'],['month','本月'],['year','今年']];
  let period='week',selectedDay=null,generation=0;
  const controls=periods.map(([value,label])=>{
    const button=el('button','activity-period',t(label));button.type='button';button.dataset.period=value;
    button.onclick=()=>{period=value;void render();};q('activity-periods').append(button);return button;
  });
  async function render(){
    const version=++generation,now=Date.now(),requested=period;
    root.setAttribute('aria-busy','true');
    let summary;
    try{summary=await loadSummary(requested,now);}
    catch(error){
      if(version===generation){root.removeAttribute('aria-busy');q('activity-range').textContent=t('操作失败');}
      console.warn(error);return;
    }
    if(version!==generation)return;
    root.removeAttribute('aria-busy');
    for(const button of controls)button.setAttribute('aria-pressed',String(button.dataset.period===period));
    q('activity-range').textContent=dates(summary.first,{month:'short',day:'numeric'})+' – '+dates(summary.last,{month:'short',day:'numeric',year:'numeric'});
    q('activity-disclosure').textContent=t(summary.cloud==='synced'?'包含已同步及本机待同步的阅读足迹，时长为前台活动估算。':'正在等待云同步，目前显示本机阅读足迹。');
    const metrics=[
      ['阅读时长',duration(summary.seconds)],['活跃天数',formatNumber(summary.activeDays)],
      ['日均阅读时长',duration(summary.activeDays?Math.round(summary.seconds/summary.activeDays):0)],['累计阅读时长',duration(summary.totalSeconds)]
    ];
    q('activity-metrics').replaceChildren(...metrics.map(([label,value])=>{
      const metric=el('div','activity-metric');metric.append(el('span','activity-label',t(label)),el('strong','activity-value',value));return metric;
    }));
    const annual=summary;
    q('activity-calendar-year').textContent=String(new Date(now).getFullYear());
    const dayMap=new Map(annual.days.map(day=>[day.date,day.seconds]));
    if(!dayMap.has(selectedDay))selectedDay=annual.last;
    const selectDay=date=>{
      selectedDay=date;
      q('activity-day-detail').textContent=dates(date,{month:'long',day:'numeric',weekday:'short'})+' · '+duration(dayMap.get(date));
      for(const cell of q('activity-calendar').querySelectorAll('button'))cell.setAttribute('aria-pressed',String(cell.dataset.date===date));
    };
    const calendar=q('activity-calendar'),start=new Date(annual.days[0].date+'T12:00:00'),offset=(start.getDay()+6)%7;
    const cells=annual.days.map((day,i)=>{
      const cell=el('button','activity-cell');cell.type='button';cell.dataset.date=day.date;cell.dataset.level=String(level(day.seconds));
      cell.style.gridColumn=String(Math.floor((i+offset)/7)+1);cell.style.gridRow=String((i+offset)%7+2);
      cell.title=dates(day.date,{month:'long',day:'numeric'})+' · '+duration(day.seconds);
      cell.setAttribute('aria-label',cell.title);
      cell.onclick=()=>selectDay(day.date);
      return cell;
    });
    // A single keyboard entry point; arrows navigate adjacent days/weeks.
    calendar.onkeydown=event=>{
      const index=cells.indexOf(event.target);
      const step={ArrowLeft:-7,ArrowRight:7,ArrowUp:-1,ArrowDown:1}[event.key];
      if(index<0||!step)return;
      event.preventDefault();const next=cells[Math.max(0,Math.min(cells.length-1,index+step))];
      selectDay(next.dataset.date);for(const cell of cells)cell.tabIndex=cell===next?0:-1;next.focus();
    };
    for(const cell of cells){
      cell.tabIndex=cell.dataset.date===selectedDay?0:-1;
      cell.addEventListener('click',()=>{for(const other of cells)other.tabIndex=other===cell?0:-1;});
    }
    const months=annual.days.flatMap((day,i)=>{
      if(!day.date.endsWith('-01'))return [];
      const label=el('span','activity-month',dates(day.date,{month:'short'}));
      label.style.gridColumn=String(Math.floor((i+offset)/7)+1);label.style.gridRow='1';return [label];
    });
    calendar.replaceChildren(...months,...cells);selectDay(selectedDay);
    const max=Math.max(60,...summary.trend.map(day=>day.seconds));
    const bars=summary.trend.map((day,i)=>{
      const column=el('div','activity-bar-column'),track=el('div','activity-bar-track'),bar=el('div','activity-bar');
      const monthly=period==='year',label=dates(monthly?day.date+'-01':day.date,monthly?{month:'short'}:{day:'numeric'});
      column.title=(monthly?label:dates(day.date,{month:'short',day:'numeric'}))+' · '+duration(day.seconds);
      column.setAttribute('aria-label',column.title);column.setAttribute('role','img');
      bar.style.height=(day.seconds/max*100)+'%';if(day.seconds)bar.dataset.nonzero='true';track.append(bar);
      column.append(track,el('span','activity-bar-label',period==='month'&&i%5!==0&&i!==summary.trend.length-1?'':label));return column;
    });
    q('activity-trend').replaceChildren(...bars);
  }
  return {refresh:render};
}
