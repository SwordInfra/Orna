import assert from 'node:assert/strict';

// Space content streams by 12 MiB. Scans often store each page dictionary
// beside its image instead of grouping all dictionaries in the first block.
// Large unreferenced streams are virtual. Materialize only requested bytes.
export function sparsePdf({distributed=false}={}){
  const pages=12,stride=12*1024*1024;
  const pieces=[],offsets=[],contents=[],requests=[];
  let length=0;
  function append(text){
    const bytes=Buffer.from(text,'ascii');
    pieces.push({offset:length,bytes});
    length+=bytes.length;
  }
  function object(body){
    offsets.push(length);
    append(offsets.length+' 0 obj\n'+body+'\nendobj\n');
  }
  append('%PDF-1.4\n');
  object('<< /Type /Catalog /Pages 2 0 R >>');
  const kids=Array.from({length:pages},(_,i)=>(distributed?5+3*i:4+i)+' 0 R');
  object('<< /Type /Pages /Count '+pages+' /Kids ['+kids.join(' ')+'] >>');
  object('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  function dictionary(stream){
    object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+stream+' 0 R >>');
  }
  if(!distributed)for(let i=0;i<pages;i++)dictionary(5+pages+2*i);
  for(let page=1;page<=pages;page++){
    offsets.push(length);
    append(offsets.length+' 0 obj\n<< /Length '+stride+' >>\nstream\n');
    length+=stride;
    append('\nendstream\nendobj\n');
    if(distributed)dictionary(offsets.length+2);
    contents[page]=length;
    const text='BT /F1 28 Tf 80 700 Td (Sparse archive page '+page+') Tj ET';
    object('<< /Length '+text.length+' >>\nstream\n'+text+'\nendstream');
  }
  const xref=length;
  append('xref\n0 '+(offsets.length+1)+'\n0000000000 65535 f \n');
  for(const offset of offsets)append(String(offset).padStart(10,'0')+' 00000 n \n');
  append('trailer\n<< /Size '+(offsets.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');

  function serve(req,res){
    const range=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
    assert.ok(range,'large archive must never be fetched in full');
    const start=Number(range[1]),end=Math.min(Number(range[2])+1,length);
    const size=1024*1024;
    assert.equal(start%size,0,'expected a MiB-aligned start');
    assert.ok(start<end&&end===Math.min(start+size,length),'expected a full 1 MiB block or the tail');
    const block=Buffer.alloc(end-start,32);
    for(const {offset,bytes} of pieces){
      if(offset>=end||offset+bytes.length<=start)continue;
      bytes.copy(block,Math.max(0,offset-start),Math.max(0,start-offset));
    }
    requests.push({start,end});
    res.writeHead(206,{'content-type':'application/pdf','content-length':block.length,
      'content-range':'bytes '+start+'-'+(end-1)+'/'+length,'accept-ranges':'bytes',
      'cache-control':'no-store',etag:'"sparse-1"'});
    res.end(block);
  }
  const requested=page=>requests.some(({start,end})=>start<=contents[page]&&contents[page]<end);
  const transferred=()=>requests.reduce((sum,{start,end})=>sum+end-start,0);
  return {length,serve,requested,transferred,get count(){return requests.length;}};
}
