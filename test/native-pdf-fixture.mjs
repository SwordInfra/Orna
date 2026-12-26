export function fixturePdf(label="Orna test",{pages=12,outline=false,visualMarker=false,smallText=false,searchRuns=false}={}){
  if(!/^[A-Za-z0-9 -]+$/.test(label))throw Error('Invalid fixture label');
  if(!Number.isInteger(pages)||pages<(outline?7:1))throw Error('Invalid page count');
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],kids=[];
  if(smallText)objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>');
  for(let n=1;n<=pages;n++){
    const page=objects.length+1;kids.push(page+' 0 R');
    const stream='BT /F1 28 Tf 80 700 Td ('+label+' page '+n+') Tj ET'+(visualMarker?'\nq 1 0 1 rg 80 620 400 16 re f Q':'')+(smallText?'\nBT /F2 8 Tf 80 585 Td (Small serif text: the quick brown fox jumps over the lazy dog. 0123456789) Tj 0 -12 Td (Fine details, subscripts, footnotes, and reference numbers.) Tj /F2 10 Tf 0 -14 Td (Normal reading size should preserve crisp text.) Tj ET':'')+
      (searchRuns&&n===3?'\nBT /F1 14 Tf 80 500 Td (First search) Tj 0 -20 Td (phrase here.) Tj '+
        '0 -40 Td (Second search) Tj 0 -20 Td (phrase there.) Tj ET':'');
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R '+(smallText?'/F2 4 0 R ':'')+'>> >> /Contents '+(page+1)+' 0 R >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream');
  }
  objects[1]='<< /Type /Pages /Count '+pages+' /Kids ['+kids.join(' ')+'] >>';
  if(outline){
    const root=objects.length+1,chapter=root+1,section=root+2;
    objects[0]='<< /Type /Catalog /Pages 2 0 R /Outlines '+root+' 0 R >>';
    objects.push('<< /Type /Outlines /First '+chapter+' 0 R /Last '+chapter+' 0 R /Count 2 >>',
      '<< /Title (Chapter One) /Parent '+root+' 0 R /First '+section+' 0 R /Last '+section+' 0 R /Count 1 /Dest ['+kids[0]+' /Fit] >>',
      '<< /Title (Section Seven) /Parent '+chapter+' 0 R /Dest ['+kids[6]+' /Fit] >>');
  }
  let content='%PDF-1.4\n';const offsets=[];
  for(const [i,o] of objects.entries()){offsets.push(content.length);content+=(i+1)+' 0 obj\n'+o+'\nendobj\n';}
  const pos=content.length;
  content+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+pos+'\n%%EOF\n';
  return Buffer.from(content);
}
