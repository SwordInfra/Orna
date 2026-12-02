using System.IO.Compression;
using System.Text.Json;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;
using System.Security.Cryptography;

namespace Orna;
internal static class SelfTest
{
    static void Check(bool value){if(!value)throw new Exception("Assertion failed");}
    static void Reject(Action a){try{a();}catch{return;}throw new Exception("Expected rejection");}
    internal static int Run()
    {
        var temp=Path.Combine(Path.GetTempPath(),"orna-test-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(temp);
        try{
            var privateKey=new Ed25519PrivateKeyParameters(RandomNumberGenerator.GetBytes(32),0);
            var payload=JsonSerializer.SerializeToUtf8Bytes(new Release("extension","1.2.3",new string('a',64),42));
            var signer=new Ed25519Signer();signer.Init(true,privateKey);signer.BlockUpdate(payload,0,payload.Length);
            var sig=signer.GenerateSignature();
            byte[] Envelope()=>JsonSerializer.SerializeToUtf8Bytes(new {payload=Convert.ToBase64String(payload),signature=Convert.ToBase64String(sig)});
            Check(Core.Verify(Envelope(),"extension",privateKey.GeneratePublicKey().GetEncoded()).version=="1.2.3");
            Reject(()=>Core.Verify(Envelope(),"windows-installer",privateKey.GeneratePublicKey().GetEncoded()));
            sig[0]^=1;Reject(()=>Core.Verify(Envelope(),"extension",privateKey.GeneratePublicKey().GetEncoded()));
            Reject(()=>Core.Parse("65536.0.0"));
            Check(InstallerState.Intent("1.0.1",null,false)==InstallIntent.Install);
            Check(InstallerState.Intent("1.0.1","1.0.0",true)==InstallIntent.Update);
            Check(InstallerState.Intent("1.0.1","1.0.1",true)==InstallIntent.Open);
            Check(InstallerState.Intent("1.0.1","1.0.2",true)==InstallIntent.Newer);
            Check(InstallerState.Intent("1.0.1","1.0.1",false)==InstallIntent.Repair);
            Check(InstallerState.Intent("1.0.1","1.0.2",false)==InstallIntent.Blocked);
            Check(InstallerState.Labels(InstallIntent.Open).action=="Open Orna");
            // Existing app/extension files do not imply the browser is configured.
            Check(InstallerState.NeedsSetup(new[]{false,true}));
            Check(InstallerState.NeedsSetup(new[]{false}));
            Check(InstallerState.NeedsSetup(Array.Empty<bool>()));
            Check(!InstallerState.NeedsSetup(new[]{true,true}));
            Check(InstallerState.NextAction(InstallIntent.Open,true,false)=="Set up browsers");
            Check(InstallerState.NextAction(InstallIntent.Newer,true,false)=="Set up browsers");
            Check(InstallerState.NextAction(InstallIntent.Update,true,false)=="Update");
            Check(InstallerState.NextAction(InstallIntent.Open,false,false)=="Open Orna");
            var zip=Path.Combine(temp,"bad.zip");using(var a=ZipFile.Open(zip,ZipArchiveMode.Create))a.CreateEntry("../escape");
            var stage=Path.Combine(temp,"stage");Directory.CreateDirectory(stage);
            Reject(()=>Core.Extract(zip,stage));Check(!File.Exists(Path.Combine(temp,"escape")));
            var old=Path.Combine(temp,"old");Directory.CreateDirectory(old);File.WriteAllText(Path.Combine(old,"preserved"),"yes");
            Reject(()=>Core.ReplaceDirectory(Path.Combine(temp,"missing"),old));Check(File.Exists(Path.Combine(old,"preserved")));
            File.WriteAllText(Path.Combine(stage,"manifest.json"),JsonSerializer.Serialize(new {version="1.2.3",key=Core.Key("ExtensionKey")}));
            Check(Core.Manifest(stage)=="1.2.3");
            var profile=Guid.NewGuid();var reports=Path.Combine(temp,"reports");
            var reply=Native.Receive(JsonSerializer.SerializeToUtf8Bytes(new {version="1.2.2",browser="edge",profile=profile.ToString()}),stage,reports);
            Check(JsonDocument.Parse(reply).RootElement.GetProperty("version").GetString()=="1.2.3");Check(File.Exists(Path.Combine(reports,$"edge-{profile:D}.json")));
            Reject(()=>Native.Receive(JsonSerializer.SerializeToUtf8Bytes(new {version="1.2.2",browser="../evil",profile=profile.ToString()}),stage,reports));
            var browser=Browser.All.First(b=>b.Id=="edge");var data=Path.Combine(temp,"profiles");var pref=Path.Combine(data,"Default");Directory.CreateDirectory(pref);
            var now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            BrowserStatus Inspect(bool running=true)=>BrowserSetup.Inspect(browser,stage,running,data,reports,now);
            Check(Inspect().Stage==0&&!Inspect().Verified);
            Core.AtomicJson(Path.Combine(pref,"Preferences"),new {extensions=new {ui=new {developer_mode=true}}});
            Core.AtomicJson(Path.Combine(pref,"Secure Preferences"),new {});
            Check(Inspect().Stage==1);
            void Registration(string path,bool disabled=false)=>Core.AtomicJson(Path.Combine(pref,"Secure Preferences"),new {extensions=new {settings=new Dictionary<string,object>{{new Uri(Core.ExtensionOrigin).Host,new {path,state=1,disable_reasons=disabled?new[]{1}:Array.Empty<int>()}}}}});
            Registration(Path.Combine(temp,"wrong"));Check(Inspect().Stage==1);
            Registration(stage);Check(Inspect().Stage==2);
            Native.Receive(JsonSerializer.SerializeToUtf8Bytes(new {version="1.2.3",browser="edge",profile=profile.ToString()}),stage,reports);
            Check(Inspect().Stage==3&&Inspect().Action=="Manage");
            Check(BrowserSetup.AllReady(new[]{browser},new Dictionary<Browser,BrowserStatus>{{browser,Inspect()}}));
            Check(!BrowserSetup.AllReady(Array.Empty<Browser>(),new Dictionary<Browser,BrowserStatus>()));
            Check(!BrowserSetup.Inspect(browser,stage,true,data,reports,now+100).Verified);
            Check(BrowserSetup.Inspect(browser,stage,false,data,reports,now+100).Verified);
            Registration(stage,true);Check(Inspect().Stage==2&&!Inspect().Verified);
            Native.RequestRetry("1.2.3",reports);
            var retried=Native.Receive(JsonSerializer.SerializeToUtf8Bytes(new {version="1.2.2",browser="edge",profile=profile.ToString()}),stage,reports);
            Check(Guid.TryParse(JsonDocument.Parse(retried).RootElement.GetProperty("generation").GetString(),out _));
            UiSmoke.Run(stage);
            Core.ReplaceDirectory(stage,old);Check(File.Exists(Path.Combine(old,"manifest.json")));return 0;
        }catch(Exception e){Console.Error.WriteLine(e);return 1;}finally{Directory.Delete(temp,true);}
    }
}
