// Browser-only network switch. TLS is forwarded without interception.
// Node's independent production API observer remains online.
import {createServer} from 'node:http';
import {connect} from 'node:net';

export async function createEdgeNetworkProxy(){
  let offline=false;
  const sockets=new Set();
  const track=s=>{sockets.add(s);s.once('close',()=>sockets.delete(s));s.on('error',()=>{});return s;};
  const server=createServer((req,res)=>{res.writeHead(502);res.end();});
  server.on('connection',track);
  server.on('connect',(req,client,head)=>{
    // Restrict the test proxy to the two public HTTPS origins used by the test.
    const allowed=/^(swordlab\.dev|mozilla\.github\.io):443$/.exec(req.url);
    if(offline||!allowed){client.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');return;}
    const upstream=track(connect(443,allowed[1]));
    upstream.once('connect',()=>{
      if(offline){client.destroy();upstream.destroy();return;}
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if(head.length)upstream.write(head);
      client.pipe(upstream);upstream.pipe(client);
    });
    upstream.on('error',()=>client.destroy());
    client.once('close',()=>upstream.destroy());
    upstream.once('close',()=>client.destroy());
  });
  await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
  return {address:'http://127.0.0.1:'+server.address().port,
    setOffline(value){offline=value;for(const s of sockets)s.destroy();},
    async close(){for(const s of sockets)s.destroy();await new Promise(r=>server.close(r));}};
}
