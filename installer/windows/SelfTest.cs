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
            Core.ReplaceDirectory(stage,old);Check(File.Exists(Path.Combine(old,"manifest.json")));return 0;
        }catch(Exception e){Console.Error.WriteLine(e);return 1;}finally{Directory.Delete(temp,true);}
    }
}
