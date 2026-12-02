using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Reflection;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;

namespace Orna;
internal record Release(string kind, string version, string sha256, long size);
internal static class Core
{
    internal const string Origin = "https://assets.swordlab.dev/orna/";
    internal const string ExtensionOrigin = "chrome-extension://ilpahamkhcndfjpjjoolljlidffdfgof/";
    internal const long Limit = 536870912;
    internal static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SwordLab", "Orna");
    internal static string Extension => Path.Combine(Root, "Extension");
    internal static string App => Path.Combine(Root, "Orna.exe");
    internal static string Version => Assembly.GetExecutingAssembly().GetName().Version!.ToString(3);
    internal static string Key(string name) { using var r = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream(name)!); return r.ReadToEnd().Trim(); }
    internal static System.Version Parse(string v)
    {
        if (!Regex.IsMatch(v, @"\A[0-9]{1,5}(\.[0-9]{1,5}){2}\z") || v.Split('.').Any(x=>int.Parse(x)>65535)) throw new InvalidDataException("Invalid version.");
        return System.Version.Parse(v);
    }
    internal static Release Verify(byte[] envelope, string kind, byte[] key)
    {
        if (envelope.Length > 16384) throw new InvalidDataException("Feed is too large.");
        using var doc = JsonDocument.Parse(envelope);
        var payload = Convert.FromBase64String(doc.RootElement.GetProperty("payload").GetString()!);
        var signature = Convert.FromBase64String(doc.RootElement.GetProperty("signature").GetString()!);
        var verifier = new Ed25519Signer(); verifier.Init(false, new Ed25519PublicKeyParameters(key,0));
        verifier.BlockUpdate(payload,0,payload.Length);
        if (!verifier.VerifySignature(signature)) throw new InvalidDataException("Invalid release signature.");
        var release = JsonSerializer.Deserialize<Release>(payload) ?? throw new InvalidDataException("Missing release.");
        if (release.kind != kind || !Regex.IsMatch(release.sha256, @"\A[a-f0-9]{64}\z") || release.size <= 0 || release.size > Limit) throw new InvalidDataException("Invalid release metadata.");
        Parse(release.version); return release;
    }
    internal static string Url(Release r) => Origin + (r.kind == "extension" ? $"extension/releases/{r.sha256}/Orna-Extension-{r.version}.zip" : $"windows/releases/{r.sha256}/Orna-Installer-{r.version}.exe");
    private static readonly HttpClient Http = new(new HttpClientHandler { AllowAutoRedirect=false, UseCookies=false }) { Timeout=TimeSpan.FromMinutes(5) };
    private static async Task Read(string url, Stream output, long max)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(5));
        using var request = new HttpRequestMessage(HttpMethod.Get,url);
        request.Headers.CacheControl = new() { NoCache=true };
        using var response = await Http.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,timeout.Token);
        if (response.StatusCode != HttpStatusCode.OK || response.Content.Headers.ContentLength > max) throw new IOException("Download unavailable.");
        using var stream = await response.Content.ReadAsStreamAsync(timeout.Token);
        var buf = new byte[65536]; long total=0; int n;
        while ((n=await stream.ReadAsync(buf.AsMemory(),timeout.Token))>0) { if ((total+=n)>max) throw new InvalidDataException("Download exceeds limit."); await output.WriteAsync(buf.AsMemory(0,n),timeout.Token); }
    }
    internal static async Task<Release> Feed(string kind)
    {
        using var output=new MemoryStream();
        await Read(Origin+(kind=="extension"?"extension":"windows")+"/update.json",output,16384);
        return Verify(output.ToArray(),kind,Convert.FromBase64String(Key("UpdateKey")));
    }
    internal static async Task Download(Release r,string file)
    {
        await using (var output=File.Open(file,FileMode.CreateNew,FileAccess.Write,FileShare.None)) await Read(Url(r),output,r.size);
        using var input=File.OpenRead(file);
        if (input.Length!=r.size || !Convert.ToHexString(SHA256.HashData(input)).Equals(r.sha256,StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Downloaded file failed verification.");
    }
    internal static string Manifest(string folder, string? version=null)
    {
        using var doc=JsonDocument.Parse(File.ReadAllBytes(Path.Combine(folder,"manifest.json")));
        var root=doc.RootElement;
        var v=root.GetProperty("version").GetString()!;
        Parse(v);
        if (root.GetProperty("key").GetString()!=Key("ExtensionKey") || (version!=null && v!=version)) throw new InvalidDataException("Extension identity or version mismatch.");
        return v;
    }
    internal static string? Installed() { try { return Manifest(Extension); } catch { return null; } }
    internal static void Extract(string zip, string target)
    {
        using var archive=ZipFile.OpenRead(zip);
        long total=0; var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var e in archive.Entries)
        {
            var name=e.FullName.TrimEnd('/');
            var parts=name.Split('/');
            if (parts.Any(p=>p.Length==0 || p=="." || p==".." || p.EndsWith('.') || p.EndsWith(' ') || p.IndexOfAny(Path.GetInvalidFileNameChars())>=0 || Regex.IsMatch(p,@"\A(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|\z)",RegexOptions.IgnoreCase)) || name.Contains('\\') || !seen.Add(name) || ((e.ExternalAttributes>>16)&0xf000)==0xa000 || (e.ExternalAttributes&0x400)!=0)
                throw new InvalidDataException("Unsafe ZIP entry.");
            if (e.Length<0 || (total+=e.Length)>Limit) throw new InvalidDataException("Archive exceeds limit.");
            var path=Path.GetFullPath(Path.Combine(target,name));
            if (!path.StartsWith(Path.GetFullPath(target)+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Unsafe ZIP path.");
            if (e.FullName.EndsWith('/')) Directory.CreateDirectory(path);
            else { Directory.CreateDirectory(Path.GetDirectoryName(path)!); using var input=e.Open(); using var output=File.Open(path,FileMode.CreateNew); var buf=new byte[65536]; long count=0; int n; while((n=input.Read(buf))>0){if((count+=n)>e.Length)throw new InvalidDataException("Invalid ZIP length."); output.Write(buf,0,n);} if(count!=e.Length)throw new InvalidDataException("Truncated ZIP entry."); }
        }
    }
    internal static void ReplaceDirectory(string stage,string destination)
    {
        string backup=destination+".previous-"+Guid.NewGuid().ToString("N");
        bool old=Directory.Exists(destination);
        if(old) Directory.Move(destination,backup);
        try { Directory.Move(stage,destination); } catch { if(old) Directory.Move(backup,destination); throw; }
        if(old) try { Directory.Delete(backup,true); } catch { /* Installed files are already committed. */ }
    }
    internal static async Task InstallExtension(Release r)
    {
        Directory.CreateDirectory(Root);
        var old=Installed(); if(old!=null && Parse(old)>Parse(r.version)) throw new InvalidDataException("Refusing extension downgrade.");
        var stage=Path.Combine(Root,"stage-"+Guid.NewGuid().ToString("N")); Directory.CreateDirectory(stage);
        var zip=stage+".zip";
        try { await Download(r,zip); Extract(zip,stage); Manifest(stage,r.version); ReplaceDirectory(stage,Extension); }
        finally { if(File.Exists(zip))File.Delete(zip); if(Directory.Exists(stage))Directory.Delete(stage,true); }
    }
    internal static void AtomicJson(string path,object value)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var tmp=path+"."+Guid.NewGuid().ToString("N");
        try {File.WriteAllBytes(tmp,JsonSerializer.SerializeToUtf8Bytes(value));File.Move(tmp,path,true);}
        finally {if(File.Exists(tmp))File.Delete(tmp);}
    }
}
