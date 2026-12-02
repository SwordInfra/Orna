import {validPage} from '../pdf-progress.mjs';

// Matching checkpoints are evidence from the reader, not native ground truth.
// Keep this experimental permission scoped to the current document layout.
const valid=(s,count)=>validPage(s?.page)&&s.page<=count&&Number.isFinite(s.y)&&s.y>=0;
export const checkpointDistance=count=>Math.max(1,Math.min(count-1,Math.max(2,Math.ceil(count/4))));
export function validSafariCheckpoints(points,count){
  return Array.isArray(points)&&points.length===2&&points.every(p=>valid(p,count))&&
    Math.abs(points[0].page-points[1].page)>=checkpointDistance(count)&&
    Math.abs(points[0].y-points[1].y)>=32&&
    Math.sign(points[1].page-points[0].page)===Math.sign(points[1].y-points[0].y);
}
export function createSafariAutoCapture(count){
  let points=[],active=false,lastY=null,lastPage=null;
  function reset(){points=[];active=false;lastY=lastPage=null;}
  return {
    reset,
    get active(){return active;},
    get checkpoints(){return points.map(p=>({...p}));},
    checkpoint(actual,sample){
      if(active||!valid(sample,count)||actual!==sample.page){reset();return false;}
      const next={page:actual,y:sample.y};
      if(!points.length){points=[next];return false;}
      if(!validSafariCheckpoints([points[0],next],count))return false;
      points=[points[0],next];return true;
    },
    enable(sample){
      if(!validSafariCheckpoints(points,count)||!valid(sample,count)||
         points[1].page!==sample.page||Math.abs(points[1].y-sample.y)>1)return false;
      active=true;lastY=sample.y;lastPage=sample.page;return true;
    },
    observe(sample){
      if(!active||!valid(sample,count)||Math.abs(sample.y-lastY)<1)return null;
      lastY=sample.y;
      return sample.page===lastPage?null:sample.page;
    },
    saved(page){if(active)lastPage=page;},
    rebase(sample){if(active&&valid(sample,count)){lastY=sample.y;lastPage=sample.page;}}
  };
}
