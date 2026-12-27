import {getLocale,t} from './i18n.mjs';
import {recordIcon} from './record-presentation.mjs';
import {getReadingStatus} from './reading-status.mjs';
import {readingDate} from './reading-activity.mjs';
import {recentReadingAt} from './recent-reading.mjs';

function dateFormatter(options){
  const formatter=new Intl.DateTimeFormat(getLocale(),options);
  return day=>formatter.format(new Date(day+'T12:00:00'));
}
const formatNumber=value=>new Intl.NumberFormat(getLocale()).format(value);
function duration(seconds){
  if(seconds<60)return t('{0} 秒',formatNumber(seconds));
  const minutes=Math.floor(seconds/60);
  if(minutes<60)return t('{0} 分钟',formatNumber(minutes));
  return t('{0} 小时 {1} 分钟',formatNumber(Math.floor(minutes/60)),formatNumber(minutes%60));
}
export function activityTrendScale(values){
  const peak=Math.max(60,...values),target=peak/4;
  const steps=[15,30,60,120,300,600,900,1800,3600,7200,10800,21600,43200,86400];
  const step=steps.find(value=>value>=target)??Math.ceil(target/86400)*86400;
  const max=Math.ceil(peak/step)*step;
  return {max,ticks:Array.from({length:max/step+1},(_,i)=>i*step)};
}
const preciseDuration=seconds=>seconds>=60&&seconds%60?duration(seconds)+' '+duration(seconds%60):duration(seconds);
const level=seconds=>seconds<=0?0:seconds<16*60?1:seconds<35*60?2:seconds<60*60?3:4;

// Activity summaries intentionally contain no document identifiers. Count only
// the current shelf's dated reading evidence, never enrollment or metadata edits.
function bookCounts(books,first,now){
  const start=new Date(first+'T00:00:00').getTime();
  const inPeriod=value=>Number.isFinite(value)&&value>=start&&value<=now;
  let read=0,finished=0;
  for(const book of books){
    if(!book.tracked)continue;
    const status=getReadingStatus(book);
    if(status==='unread')continue;
    const completed=status==='finished'&&inPeriod(book.finishedAt??book.libraryFieldTimes?.reading_status);
    if(completed)finished++;
    if(completed||inPeriod(recentReadingAt(book)))read++;
  }
  return {read,finished};
}

function sameDays(before,after){
  return before?.length===after.length&&after.every(({date,seconds},i)=>date===before[i].date&&seconds===before[i].seconds);
}

export function configureReadingActivityTab(tab,signedIn){
  tab.hidden=!signedIn;return !!signedIn;
}
export function installReadingActivity(root,{loadSummary,onCloudChange}={}){
  const doc=root.ownerDocument;
  const el=(tag,className,content)=>{const node=doc.createElement(tag);if(className)node.className=className;if(content!==undefined)node.textContent=content;return node;};
  const q=id=>root.querySelector('#'+id);
  const periods=[['week','本周'],['month','本月'],['year','今年']];
  let period='month',selectedDay=null,generation=0,books=[];
  const narrow=doc.defaultView.matchMedia?.('(max-width:620px)');
  let layoutCalendar,previous;
  narrow?.addEventListener('change',()=>layoutCalendar?.());
  const tooltip=el('div','activity-tooltip');tooltip.setAttribute('role','tooltip');tooltip.hidden=true;
  root.append(tooltip);
  let activeAnchor=null,headerHint=null;
  function hideTooltip(anchor){
    if(anchor&&activeAnchor!==anchor)return;
    if(headerHint){
      headerHint.node.textContent=headerHint.value;
      headerHint.node.closest('.activity-panel').classList.remove('is-inspecting');
      headerHint=null;
    }
    tooltip.hidden=true;activeAnchor=null;
  }
  function positionTooltip(){
    if(!activeAnchor)return;
    if(!activeAnchor.isConnected){hideTooltip();return;}
    const rect=activeAnchor.getBoundingClientRect(),view=doc.defaultView,tip=tooltip.getBoundingClientRect();
    const pane=root.getBoundingClientRect();
    const start=Math.max(0,pane.top),end=Math.min(view.innerHeight,pane.bottom);
    if(rect.width&&rect.height&&(rect.bottom<=start||rect.top>=end||rect.right<=0||rect.left>=view.innerWidth)){hideTooltip();return;}
    const left=Math.max(8,Math.min(rect.left+(rect.width-tip.width)/2,view.innerWidth-tip.width-8));
    const top=rect.top-tip.height-8>=start+8?rect.top-tip.height-8:rect.bottom+8;
    tooltip.style.left=left+'px';tooltip.style.top=top+'px';
  }
  function showTooltip(anchor,label){
    hideTooltip();
    const node=q(anchor.dataset.date?'activity-calendar-year':'activity-average');
    headerHint={node,value:node.textContent};
    node.textContent=label;
    node.closest('.activity-panel').classList.add('is-inspecting');
    activeAnchor=anchor;tooltip.textContent=label;tooltip.hidden=false;positionTooltip();
  }
  function bindTooltip(node,label){
    node.setAttribute('aria-label',label);
    node.addEventListener('mouseenter',()=>showTooltip(node,label));
    node.addEventListener('mouseleave',()=>hideTooltip(node));
    node.addEventListener('focus',()=>showTooltip(node,label));
    node.addEventListener('blur',()=>hideTooltip(node));
    node.addEventListener('keydown',event=>{if(event.key==='Escape')hideTooltip(node);});
  }
  doc.defaultView.addEventListener('scroll',positionTooltip,true);
  doc.defaultView.addEventListener('resize',positionTooltip);

  const controls=periods.map(([value,label])=>{
    const button=el('button','activity-period',t(label));button.type='button';button.dataset.period=value;
    button.onclick=()=>{period=value;void render();};q('activity-periods').append(button);return button;
  });
  async function render(records=books){
    books=records;
    const version=++generation,now=Date.now(),requested=period;
    root.setAttribute('aria-busy','true');
    let summary;
    try{summary=await loadSummary(requested,now);}
    catch(error){
      if(version===generation){
        root.removeAttribute('aria-busy');
        q('activity-range').hidden=false;
        q('activity-range').textContent=t('操作失败');
        onCloudChange?.('pending');
      }
      console.warn(error);return;
    }
    if(version!==generation)return;
    root.removeAttribute('aria-busy');
    for(const button of controls)button.setAttribute('aria-pressed',String(button.dataset.period===period));
    q('activity-range').hidden=true;
    onCloudChange?.(summary.hasPending?'pending':summary.cloud);
    q('activity-disclosure').textContent=t(summary.cloud==='synced'?'包含已同步及本机待同步的阅读足迹，时长为前台活动估算。':'正在等待云同步，目前显示本机阅读足迹。');
    const {read,finished}=bookCounts(books,summary.first,now);
    const metrics=[
      ['clock','阅读时长',duration(summary.seconds)],['calendar','阅读天数',t('{0} 天',formatNumber(summary.activeDays))],
      ['book','读过',t('{0} 本',formatNumber(read))],['finished','读完',t('{0} 本',formatNumber(finished))]
    ];
    q('activity-metrics').replaceChildren(...metrics.map(([icon,label,value])=>{
      const metric=el('div','activity-metric'),name=el('span','activity-label'),number=el('span','activity-value');
      name.append(recordIcon(doc,icon,'activity-icon'),t(label));
      // Keep the translated order of units and the locale's grouping separators.
      value.split(/(\d[\d,]*)/).forEach((part,i)=>{if(part)number.append(i%2?el('b','',part):part);});
      metric.append(name,number);return metric;
    }));
    // Shelf changes and period changes don't invalidate the date series.
    if(sameDays(previous?.days,summary.days)&&sameDays(previous?.trend,summary.trend))return;
    hideTooltip();
    renderCalendar(summary);
    renderTrend(summary);
    previous=summary;
  }

  function renderCalendar(annual){
    q('activity-calendar-year').textContent=dateFormatter({year:'numeric'})(annual.last);
    if(!annual.days.some(day=>day.date===selectedDay))selectedDay=annual.last;
    const calendar=q('activity-calendar');
    const dayLabel=dateFormatter({month:'long',day:'numeric',weekday:'short'});
    const monthLabel=dateFormatter({month:'short'}),weekdayLabel=dateFormatter({weekday:'narrow'});
    const fullDays=[...annual.days],year=Number(annual.last.slice(0,4));
    for(const date=new Date(annual.last+'T12:00:00');;){
      date.setDate(date.getDate()+1);
      if(date.getFullYear()!==year)break;
      fullDays.push({date:readingDate(date),future:true});
    }
    const cells=fullDays.map(day=>{
      const cell=el(day.future?'span':'button','activity-cell');
      if(day.future){cell.classList.add('activity-cell-future');cell.setAttribute('aria-hidden','true');return cell;}
      cell.type='button';cell.dataset.date=day.date;cell.dataset.level=String(level(day.seconds));
      if(day.date===annual.last)cell.setAttribute('aria-current','date');
      bindTooltip(cell,dayLabel(day.date)+' · '+preciseDuration(day.seconds));
      return cell;
    });
    const realCells=cells.filter(cell=>cell.dataset.date);
    // A single keyboard entry point; arrows navigate adjacent days/weeks.
    calendar.onkeydown=event=>{
      const index=realCells.indexOf(event.target);
      const step={ArrowLeft:-7,ArrowRight:7,ArrowUp:-1,ArrowDown:1}[event.key];
      if(index<0||!step)return;
      event.preventDefault();const next=realCells[Math.max(0,Math.min(realCells.length-1,index+step))];
      next.focus();
    };
    for(const cell of realCells){
      cell.tabIndex=cell.dataset.date===selectedDay?0:-1;
      cell.addEventListener('focus',()=>{selectedDay=cell.dataset.date;for(const other of realCells)other.tabIndex=other===cell?0:-1;});
    }
    calendar.replaceChildren(...cells);
    const july=fullDays.findIndex(day=>day.date.endsWith('-07-01'));
    layoutCalendar=()=>{
      // Reposition the same buttons at the narrow breakpoint, retaining focus.
      for(const label of calendar.querySelectorAll('.activity-month,.activity-weekday'))label.remove();
      const starts=narrow?.matches&&july>0?[0,july]:[0];
      let weeks=0;
      starts.forEach((start,half)=>{
        const end=starts[half+1]??fullDays.length,row=half*8+1;
        const offset=(new Date(fullDays[start].date+'T12:00:00').getDay()+6)%7;
        weeks=Math.max(weeks,Math.ceil((end-start+offset)/7));
        for(let i=start;i<end;i++){
          const index=i-start+offset,column=String(Math.floor(index/7)+2),weekday=index%7;
          const cell=cells[i],date=fullDays[i].date;
          cell.style.gridColumn=column;cell.style.gridRow=String(row+weekday+1);
          if(date.endsWith('-01')){
            const label=el('span','activity-month',monthLabel(date));
            label.style.gridColumn=column;label.style.gridRow=String(row);calendar.append(label);
          }
          if(i<start+7&&weekday%2===0){
            const label=el('span','activity-weekday',weekdayLabel(date));
            label.style.gridColumn='1';label.style.gridRow=cell.style.gridRow;calendar.append(label);
          }
        }
      });
      calendar.style.setProperty('--activity-weeks',weeks);
    };
    layoutCalendar();
  }

  function renderTrend(summary){
    const total=summary.trend.reduce((sum,day)=>sum+day.seconds,0);
    q('activity-average').textContent=t('日均 {0}',duration(Math.round(total/(summary.trend.length||1))));
    const {max,ticks}=activityTrendScale(summary.trend.map(day=>day.seconds));
    const axis=el('div','activity-axis'),plot=el('div','activity-plot');
    axis.setAttribute('aria-hidden','true');
    const grid=el('div','activity-gridlines');grid.setAttribute('aria-hidden','true');
    for(const tick of ticks){
      const label=el('span','activity-axis-label',preciseDuration(tick)),line=el('span','activity-gridline');
      label.style.bottom=line.style.bottom=(tick/max*100)+'%';axis.append(label,el('span','activity-axis-spacer',preciseDuration(tick)));grid.append(line);
    }
    const shortDate=dateFormatter({month:'numeric',day:'numeric'}),longDate=dateFormatter({month:'long',day:'numeric'});
    const bars=summary.trend.map((day,i)=>{
      const column=el('div','activity-bar-column'),track=el('div','activity-bar-track'),bar=el('div','activity-bar');
      const label=el('span','activity-bar-label',day.date===summary.last?t('今天'):i%5===0?shortDate(day.date):'');
      if(i%10===5)label.dataset.extra='true';
      bindTooltip(column,longDate(day.date)+' · '+preciseDuration(day.seconds));
      column.tabIndex=i===summary.trend.length-1?0:-1;column.setAttribute('role','img');
      bar.style.height=(day.seconds/max*100)+'%';if(day.seconds)bar.dataset.nonzero='true';track.append(bar);
      column.append(track,label);return column;
    });
    for(const column of bars)column.addEventListener('focus',()=>{for(const other of bars)other.tabIndex=other===column?0:-1;});
    plot.onkeydown=event=>{
      const index=bars.indexOf(event.target),step={ArrowLeft:-1,ArrowRight:1}[event.key];
      if(index<0||!step)return;
      event.preventDefault();bars[Math.max(0,Math.min(bars.length-1,index+step))].focus();
    };
    plot.append(grid,...bars);q('activity-trend').replaceChildren(axis,plot);
  }
  return {refresh:render};
}
