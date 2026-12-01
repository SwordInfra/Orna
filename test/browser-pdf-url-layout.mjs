import assert from 'node:assert/strict';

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
        for(const status of ['missing','stored','uploading','error']){
          const row=document.createElement('div');row.className='record-description';
          const meta=document.createElement('div');meta.className='source-meta';
          const tag=document.createElement('span');tag.className='source-tag';tag.textContent='Online PDF';
          row.append(meta);meta.append(tag);fixture.replaceChildren(row);
          const book={id:'layout',title:'PDF',kind:'pdf',type:'online',tracked:true,url:'https://a.co/b.pdf'};
          const short=createRecordUrlGroup(document,book,{status,title:book.title});meta.append(short);
          const shortX=short.firstElementChild.getBoundingClientRect().left;
          const url='https://example.test/'+ 'a'.repeat(2048)+'.pdf';
          const group=createRecordUrlGroup(document,{...book,url},{status,title:book.title},s=>s,()=>{retries++;return {accepted:false};});
          short.replaceWith(group);
          const cloud=group.firstElementChild,file=group.lastElementChild;
          const c=cloud.getBoundingClientRect(),f=file.getBoundingClientRect(),m=meta.getBoundingClientRect();
          const hit=document.elementFromPoint(c.x+c.width/2,c.y+c.height/2)===cloud;
          results.push({width,status,stable:shortX===c.left,iconWidth:c.width,iconHeight:c.height,ordered:c.right<=f.left,contained:c.left>=m.left&&f.right<=m.right+1,ellipsis:file.scrollWidth>file.clientWidth&&getComputedStyle(file).textOverflow==='ellipsis',full:file.title===url,hit});
          if(status==='error')cloud.click();
        }
      }
      return {results,retries};
    }finally{fixture.remove();}
  });
  for(const result of results.results){
    const {width,status,...actual}=result;
    assert.deepEqual(actual,{stable:true,iconWidth:18,iconHeight:18,ordered:true,contained:true,ellipsis:true,full:true,hit:true},`${width}px ${status}`);
  }
  assert.equal(results.retries,3);
}
