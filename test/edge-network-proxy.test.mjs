import test from 'node:test';
import assert from 'node:assert/strict';
import {connect} from 'node:net';
import {createEdgeNetworkProxy} from './edge-network-proxy.mjs';
function tunnel(address,target){
  const {port,hostname}=new URL(address);
  return new Promise((resolve,reject)=>{
    const socket=connect(Number(port),hostname);
    let data='';
    socket.setTimeout(3000,()=>socket.destroy(Error('timeout')));
    socket.on('error',reject);
    socket.on('connect',()=>socket.write('CONNECT '+target+' HTTP/1.1\r\nHost: '+target+'\r\n\r\n'));
    socket.on('data',chunk=>{data+=chunk;if(data.includes('\r\n\r\n')){socket.destroy();resolve(data);}});
  });
}
test('browser network proxy rejects unapproved destinations and production TLS while offline',async()=>{
  const proxy=await createEdgeNetworkProxy();
  try{
    assert.match(await tunnel(proxy.address,'example.invalid:443'),/^HTTP\/1.1 503/);
    proxy.setOffline(true);
    assert.match(await tunnel(proxy.address,'swordlab.dev:443'),/^HTTP\/1.1 503/);
    assert.match(await tunnel(proxy.address,'mozilla.github.io:443'),/^HTTP\/1.1 503/);
  }finally{await proxy.close();}
});
