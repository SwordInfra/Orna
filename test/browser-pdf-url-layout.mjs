import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';

// Exercise the production URL renderer and CSS in a real browser without
// modifying a user's records or making any cloud requests.
export async function assertPdfUrlLayout(page){
  const results=await page.evaluate(async()=>{
    const {createRecordUrlGroup}=await import('/src/pdf-storage-ui.mjs');
    const fixture=document.createElement('div');
    Object.assign(fixture.style,{position:'fixed',left:'0',top:'0',zIndex:'99999',background:'var(--card)'});
    document.body.append(fixture);
    let retries=0;
    try{
      const results=[];
      for(const width of [150,260,560]){
        fixture.style.width=width+'px';
        for(const type of ['online','local'])for(const state of [undefined,'missing','stored','uploading','error']){
          const status=state||'missing';
          const row=document.createElement('div');row.className='record-description';
          const meta=document.createElement('div');meta.className='source-meta';
          const tag=document.createElement('span');tag.className='source-tag';tag.textContent=type==='local'?'Local PDF':'Online PDF';
          row.append(meta);meta.append(tag);fixture.replaceChildren(row);
          const book={id:'layout',title:'PDF',kind:'pdf',type,tracked:true,url:type==='local'?'file:///b.pdf':'https://a.co/b.pdf'};
          const entry=state?{status,title:book.title}:undefined;
          const short=createRecordUrlGroup(document,book,entry);meta.append(short);
          const shortX=short.firstElementChild.getBoundingClientRect().left;
          const url=(type==='local'?'file:///Users/example/':'https://example.test/')+ 'a'.repeat(2048)+'.pdf';
          const group=createRecordUrlGroup(document,{...book,url},entry,s=>s,()=>{retries++;return {accepted:false};});
          short.replaceWith(group);
          const cloud=group.firstElementChild,file=group.lastElementChild;
          const c=cloud.getBoundingClientRect(),f=file.getBoundingClientRect(),m=meta.getBoundingClientRect();
          const hit=document.elementFromPoint(c.x+c.width/2,c.y+c.height/2)===cloud;
          const marks=['check','spinner','error'].filter(name=>getComputedStyle(cloud.querySelector('.cloud-'+name)).display!=='none');
          const expectedMark={stored:'check',uploading:'spinner',error:'error'}[status];
          const correctMark=marks.join(',')===(expectedMark||'');
          const solid=getComputedStyle(cloud.querySelector('.cloud-silhouette')).fill===getComputedStyle(cloud).color;
          const stationary=getComputedStyle(cloud).animationName==='none';
          const animated=getComputedStyle(cloud.querySelector('.cloud-spinner')).animationName===(status==='uploading'?'pdf-cloud-spin':'none');
          results.push({width,type,status,stable:shortX===c.left,iconWidth:c.width,iconHeight:c.height,ordered:c.right<=f.left,contained:c.left>=m.left&&f.right<=m.right+1,ellipsis:file.scrollWidth>file.clientWidth&&getComputedStyle(file).textOverflow==='ellipsis',full:file.title===url,hit,correctMark,solid,stationary,animated});
          if(status==='error')cloud.click();
        }
      }
      return {results,retries};
    }finally{fixture.remove();}
  });
  for(const result of results.results){
    const {width,type,status,...actual}=result;
    assert.deepEqual(actual,{stable:true,iconWidth:18,iconHeight:18,ordered:true,contained:true,ellipsis:true,full:true,hit:true,correctMark:true,solid:true,stationary:true,animated:true},`${width}px ${type} ${status}`);
  }
  assert.equal(results.retries,6);
  // Capture the production icons at their actual 18px list size in both themes.
  const shots=process.env.ORNA_UI_SCREENSHOTS;
  if(shots){
    await mkdir(shots,{recursive:true});
    const originalTheme=await page.evaluate(async()=>{
      const {createRecordUrlGroup}=await import('/src/pdf-storage-ui.mjs');
      const fixture=document.createElement('div');
      fixture.id='cloud-icon-preview';
      Object.assign(fixture.style,{position:'fixed',left:'20px',top:'20px',zIndex:'99999',background:'var(--card)',color:'var(--ink)',padding:'14px',display:'grid',gap:'12px',width:'330px'});
      for(const status of ['stored','uploading','error','missing']){
        const book={id:'preview',title:'PDF',kind:'pdf',type:'online',tracked:true,url:'https://example.test/book.pdf'};
        const row=document.createElement('div');
        Object.assign(row.style,{display:'flex',alignItems:'center',gap:'12px'});
        const label=document.createElement('span');
        label.textContent=status;label.style.width='70px';
        row.append(label,createRecordUrlGroup(document,book,{status,title:book.title}));
        fixture.append(row);
      }
      document.body.append(fixture);
      return document.documentElement.getAttribute('data-theme');
    });
    try{
      for(const theme of ['light','dark']){
        await page.evaluate(theme=>document.documentElement.setAttribute('data-theme',theme),theme);
        await page.locator('#cloud-icon-preview').screenshot({path:join(shots,'cloud-status-'+theme+'.png')});
      }
    }finally{
      await page.evaluate(theme=>{
        document.querySelector('#cloud-icon-preview')?.remove();
        if(theme===null)document.documentElement.removeAttribute('data-theme');
        else document.documentElement.setAttribute('data-theme',theme);
      },originalTheme);
    }
  }
}
