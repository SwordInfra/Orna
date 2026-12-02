import {createServer} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,writeFile,copyFile,realpath} from 'node:fs/promises';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {fixturePdf} from './native-pdf-fixture.mjs';
import {verdict} from './safari-native-result.mjs';
const exec=promisify(execFile);
const output=resolve(process.env.ORNA_SAFARI_REPORT||'safari-native-report.json');
let report={completed:false,checks:{},status:'blocked',stage:'prepare'};
let server;
const persist=async()=>writeFile(output,JSON.stringify(report,null,2)+'\n');
try{
  if(process.platform!=='darwin')throw Error('Real macOS Safari runner required');
  const root=await realpath(await mkdtemp(join(process.env.RUNNER_TEMP||'/tmp','orna-safari-native-')));
  const fixture=async name=>{
    const path=join(root,name+'.pdf'),bytes=fixturePdf(name);
    await writeFile(path,bytes);
    return {url:pathToFileURL(path).href,sha256:createHash('sha256').update(bytes).digest('hex'),path};
  };
  const open=await fixture('Native-open'),unopened=await fixture('Native-unopened');
  const missing=pathToFileURL(join(root,'Native-missing.pdf')).href;
  const nonce=randomUUID(),payload=join(root,'extension');
  let done;const completion=new Promise(r=>done=r);
  server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://127.0.0.1');
      if(url.pathname!=='/'+nonce){res.writeHead(404).end();return;}
      const data=JSON.parse(url.searchParams.get('data')||'null');
      if(!data||typeof data!=='object')throw Error('invalid report');
      report={...data,stage:'native-extension',status:verdict(data)};
      await persist();
      res.writeHead(200,{'Content-Type':'text/plain'}).end('Orna Safari native acceptance report received');
      console.log('Native evidence',JSON.stringify(data));
      if(data.completed||data.fatal)done();
    }catch(e){res.writeHead(400).end('Invalid report');}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const config={open:{url:open.url,sha256:open.sha256},unopened:{url:unopened.url,sha256:unopened.sha256},missing,report:'http://127.0.0.1:'+server.address().port+'/'+nonce};
  execFileSync(process.execPath,['scripts/build-safari-payload.mjs',payload],{stdio:'inherit'});
  const dir=join(payload,'src/browser');
  await copyFile('test/safari-native-background.mjs',join(dir,'ci-native-background.mjs'));
  await writeFile(join(dir,'ci-config.mjs'),'export const config='+JSON.stringify(config)+';\n');
  const html=join(dir,'safari-background.html');
  await writeFile(html,(await readFile(html,'utf8')).replace('</body>','<script type="module" src="ci-native-background.mjs"></script>\n</body>'));
  report.stage='install';await persist();
  // Set only the documented developer menu preference, never extension/site
  // access preferences. Load the synthetic file through real Safari.
  await exec('defaults',['write','com.apple.Safari','IncludeDevelopMenu','-bool','true'],{timeout:10000});
  await exec('open',['-a','Safari',open.path],{timeout:20000});
  const install=await exec('osascript',['-l','JavaScript','test/safari-install-temporary.jxa',payload],{timeout:90000,maxBuffer:1024*1024});
  console.log(install.stdout,install.stderr);
  if(!report.completed){report.stage='wait-for-native-background';await persist();}
  let timer;try{await Promise.race([completion,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('No complete native extension evidence')),150000))]);}finally{clearTimeout(timer);}
  report.status=verdict(report);
}catch(error){
  report.failure=String(error.message||error).slice(0,4000);
  if(report.failure.includes('SAFARI_UNSIGNED_AUTH_REQUIRED'))report.blocker='unsigned-extension-authorization-required';
  report.status=verdict(report);
  console.error('Safari acceptance:',report.failure);
}finally{
  await persist();server?.closeAllConnections();server?.close();
  console.log('Safari native result:',report.status);
  if(report.status!=='pass')process.exitCode=1;
}
