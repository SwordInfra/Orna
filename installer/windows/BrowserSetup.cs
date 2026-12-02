using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Orna;
internal enum Developer { Unknown, Disabled, Enabled }
internal enum Registration { Unknown, Missing, Installed }
internal record BrowserStatus(Developer Developer, Registration Registration, string Profile, bool Running, bool Enabled, string? Version, bool Verified)
{
    internal int Stage => Verified ? 3 : Registration == Orna.Registration.Installed ? 2 : Developer == Orna.Developer.Enabled ? 1 : 0;
    internal string Action => Verified ? "Manage" : Registration == Orna.Registration.Installed ? "Activate" : "Set up";
    internal string Summary => Verified ? Version + (Running ? " · Active" : " · Last verified") : Registration == Orna.Registration.Installed ? (Running ? "Awaiting verification" : "Activate on next launch") : Registration == Orna.Registration.Unknown ? "Setup status unknown" : "Setup required";
}
internal record ActivationReport(string version, string browser, string profile, long seen);
internal static class BrowserSetup
{
    static readonly string Id = new Uri(Core.ExtensionOrigin).Host;
    internal static string Root(Browser browser) => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),browser.Vendor,browser.Product,"User Data");
    internal static JsonElement Read(string file)
    {
        try {
            using var input = new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete);
            if(input.Length>64*1024*1024)return default;
            using var doc=JsonDocument.Parse(input);return doc.RootElement.Clone();
        } catch {return default;}
    }
    static JsonElement Get(JsonElement node,params string[] path)
    {
        foreach(var part in path){if(node.ValueKind!=JsonValueKind.Object||!node.TryGetProperty(part,out var next))return default;node=next;}
        return node;
    }
    static string? Str(JsonElement x)=>x.ValueKind==JsonValueKind.String?x.GetString():null;
    static int? Int(JsonElement x)=>x.ValueKind==JsonValueKind.Number&&x.TryGetInt32(out var v)?v:null;
    static bool? Bool(JsonElement x)=>x.ValueKind==JsonValueKind.True?true:x.ValueKind==JsonValueKind.False?false:null;
    static bool Profile(string? name)=>name!=null&&Regex.IsMatch(name,@"\A(Default|Profile [0-9]+)\z");
    static bool SamePath(string? path,string folder)
    {
        try{return path!=null&&Path.IsPathFullyQualified(path)&&string.Equals(Path.TrimEndingDirectorySeparator(Path.GetFullPath(path)),Path.TrimEndingDirectorySeparator(Path.GetFullPath(folder)),StringComparison.OrdinalIgnoreCase);}catch{return false;}
    }
    internal static bool Running(Browser b)
    {
        var processes=Process.GetProcessesByName(b.Id=="chrome"?"chrome":"msedge");
        try{using var current=Process.GetCurrentProcess();var session=current.SessionId;return processes.Any(p=>{try{return p.SessionId==session;}catch{return false;}});}finally{foreach(var p in processes)p.Dispose();}
    }
    internal static List<ActivationReport> Reports(Browser b,string root)
    {
        var list=new List<ActivationReport>();
        try{
            foreach(var file in Directory.EnumerateFiles(root,b.Id+"-*.json")){
                var json=Read(file);
                if(json.ValueKind!=JsonValueKind.Object)continue;
                try{
                    var report=json.Deserialize<ActivationReport>();
                    if(report!=null&&report.browser==b.Id&&Guid.TryParse(report.profile,out _)){Core.Parse(report.version);list.Add(report);}
                }catch{}
            }
        }catch{}
        return list;
    }
    internal static BrowserStatus Inspect(Browser b,string folder,bool running,string? root=null,string? reports=null,long? now=null)
    {
        root??=Root(b);reports??=Native.Reports;var clock=now??DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var last=Str(Get(Read(Path.Combine(root,"Local State")),"profile","last_used"));
        if(!Profile(last))last="Default";
        var names=new List<string>{last!};
        try{names.AddRange(Directory.EnumerateDirectories(root).Select(Path.GetFileName).Where(n=>Profile(n)&&n!=last).OrderBy(n=>n).Select(n=>n!));}catch{}
        var observations=new List<BrowserStatus>();
        foreach(var name in names)
        {
            var prefs=Read(Path.Combine(root,name,"Preferences"));var secure=Read(Path.Combine(root,name,"Secure Preferences"));
            var readable=prefs.ValueKind==JsonValueKind.Object&&secure.ValueKind==JsonValueKind.Object;
            var mode=Bool(Get(secure,"extensions","ui","developer_mode"))??Bool(Get(prefs,"extensions","ui","developer_mode"));
            var developer=mode==true?Developer.Enabled:mode==false||readable?Developer.Disabled:Developer.Unknown;
            var entry=Get(secure,"extensions","settings",Id);
            if(entry.ValueKind!=JsonValueKind.Object)entry=Get(prefs,"extensions","settings",Id);
            var installed=SamePath(Str(Get(entry,"path")),folder);
            var reg=installed?Registration.Installed:readable?Registration.Missing:Registration.Unknown;
            var reasons=Get(entry,"disable_reasons");
            var disabled=reasons.ValueKind==JsonValueKind.Array?reasons.GetArrayLength()>0:(Int(reasons)??Int(Get(entry,"disable_reason"))??0)!=0;
            var enabled=installed&&!disabled&&(Int(Get(entry,"state"))??1)==1;
            observations.Add(new(developer,reg,name,running,enabled,null,false));
        }
        var observed=observations.FirstOrDefault(x=>x.Enabled)??observations.FirstOrDefault(x=>x.Registration==Registration.Installed)??observations[0];
        string? disk=null;try{disk=Core.Manifest(folder);}catch{}
        var acks=Reports(b,reports).Where(x=>x.seen<=clock+5).OrderByDescending(x=>x.seen).ToArray();
        var matching=acks.FirstOrDefault(x=>x.version==disk&&(!running||clock-x.seen<90));
        return observed with {Verified=observed.Enabled&&matching!=null,Version=matching?.version??acks.FirstOrDefault()?.version};
    }
    internal static bool AllReady(IEnumerable<Browser> selected,IReadOnlyDictionary<Browser,BrowserStatus> statuses)
    {
        var list=selected.ToArray();return list.Length>0&&list.All(b=>statuses.TryGetValue(b,out var s)&&s.Verified);
    }
}
