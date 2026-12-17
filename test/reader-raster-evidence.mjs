// Test-only helpers: serialized into the disposable real-browser fixture.
// Copy the exact unmodified crop from the strips already being recolored;
// never request a second canvas readback or change the production renderer.
export function smallTextCrop(canvas){
  return {x:Math.round(canvas.width*75/612),y:Math.round(canvas.height*192/792),
    w:Math.round(canvas.width*400/612),h:Math.round(canvas.height*60/792)};
}
export function captureSmallTextSource(sources,canvas,image,stripY){
  const {x,y,w,h}=smallTextCrop(canvas);
  const start=Math.max(y,stripY),end=Math.min(y+h,stripY+image.height);
  if(start>=end)return;
  let source=sources.get(canvas);
  if(!source){
    source={w,h,rows:0,data:new Uint8ClampedArray(w*h*4)};
    sources.set(canvas,source);
  }
  for(let row=start;row<end;row++){
    const offset=((row-stripY)*canvas.width+x)*4;
    source.data.set(image.data.subarray(offset,offset+w*4),(row-y)*w*4);
    source.rows++;
  }
}
export function measureSmallText(actual,expected,source,fg,bg){
  if(actual.length!==expected.length||source.length!==expected.length)
    throw Error('Mismatched raster evidence');
  let count=0,diff=0,dark=0,composedDark=0,maxColorError=0,coverageError=0,inkCoverage=0;
  for(let i=0;i<expected.length;i+=4){
    let a=0,e=0,ref=0;
    for(let channel=0;channel<3;channel++){
      const k=i+channel,span=bg[channel]-fg[channel];
      a+=(actual[k]-fg[channel])*255/span/3;
      e+=(expected[k]-fg[channel])*255/span/3;
      ref+=source[k]/3;
      const mapped=Math.round(fg[channel]+span*source[k]/255);
      maxColorError=Math.max(maxColorError,Math.abs(expected[k]-mapped));
    }
    if(a<240||e<240){count++;diff+=Math.abs(a-e);}
    coverageError=Math.max(coverageError,Math.abs(ref-e));
    inkCoverage+=255-e;
    if(e<128)dark++;
    if(a<128)composedDark++;
  }
  return {count,dark,composedDark,maxColorError,coverageError,inkCoverage,
    meanDifference:diff/Math.max(1,count),darkRatio:composedDark/Math.max(1,dark)};
}

// Verify against the actual minified payload before instrumenting the
// corresponding source and compiling it with the same build options.
export async function instrumentReaderColors(source,built,compile){
  if(await compile(source)!==built)throw Error('Reader color module does not match the built payload');
  const hook='mapReaderPixels(image.data,tables);';
  if(source.split(hook).length!==2)throw Error('Expected a unique recoloring hook');
  return compile(smallTextCrop.toString()+'\n'+captureSmallTextSource.toString()+'\n'+source.replace(hook,
    "if(canvas.closest('[data-page=\\\"7\\\"]')){captureSmallTextSource(globalThis.__smallTextSources??=new WeakMap(),canvas,image,y);}"+hook));
}
