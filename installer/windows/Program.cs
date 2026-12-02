using System.Diagnostics;
using System.Buffers.Binary;
using System.Text.Json;
using Microsoft.Win32;

namespace Orna;
internal record Browser(string Id,string Name,string Vendor,string Product,string ExtensionsUrl)
{
    internal static Browser[] All => [new("chrome","Google Chrome","Google","Chrome","chrome://extensions/"),new("edge","Microsoft Edge","Microsoft","Edge","edge://extensions/")];
    internal string ShortName => Id=="chrome"?"Chrome":"Edge";
    internal string? Executable()
    {
        foreach(var root in new[]{Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)})
        {
            var path=Path.Combine(root,Vendor,Product,"Application",Id=="chrome"?"chrome.exe":"msedge.exe");
            if(File.Exists(path))return path;
        }
        // Support normal per-user or enterprise installation locations registered
        // by the browser itself (read-only; never write browser settings).
        foreach(var hive in new[]{RegistryHive.CurrentUser,RegistryHive.LocalMachine})
            foreach(var view in new[]{RegistryView.Registry64,RegistryView.Registry32})
                try{
                    using var root=RegistryKey.OpenBaseKey(hive,view);
                    using var key=root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\App Paths\"+(Id=="chrome"?"chrome.exe":"msedge.exe"));
                    var path=(key?.GetValue("") as string)?.Trim('"');
                    if(path!=null&&File.Exists(path))return path;
                }catch{}
        return null;
    }
    internal string RegistryPath => $@"Software\{Vendor}\{Product}\NativeMessagingHosts\dev.swordlab.orna";
    internal void Open(string? profile=null) { var exe=Executable()??throw new IOException("Browser not found.");var p=new ProcessStartInfo(exe){UseShellExecute=false};if(profile!=null)p.ArgumentList.Add("--profile-directory="+profile);p.ArgumentList.Add(ExtensionsUrl);Process.Start(p); }
}
internal static class Native
{
    internal static string Manifest => Path.Combine(Core.Root,"native-host.json");
    internal static string Reports => Path.Combine(Core.Root,"Activation");
    internal static void Register()
    {
        Core.AtomicJson(Manifest,new {name="dev.swordlab.orna",description="Orna update activation",path=Core.App,type="stdio",allowed_origins=new[]{Core.ExtensionOrigin}});
        foreach(var b in Browser.All)
            foreach(var view in new[]{RegistryView.Registry32,RegistryView.Registry64})
            {
                using var hk=RegistryKey.OpenBaseKey(RegistryHive.CurrentUser,view);
                using var key=hk.CreateSubKey(b.RegistryPath);
                key.SetValue("",Manifest);
            }
    }
    internal static void Unregister()
    {
        foreach(var b in Browser.All)
            foreach(var view in new[]{RegistryView.Registry32,RegistryView.Registry64})
            {
                using var hk=RegistryKey.OpenBaseKey(RegistryHive.CurrentUser,view);
                using var key=hk.OpenSubKey(b.RegistryPath);
                if(string.Equals(key?.GetValue("") as string,Manifest,StringComparison.OrdinalIgnoreCase)) { key!.Close();hk.DeleteSubKey(b.RegistryPath,false); }
            }
        if(File.Exists(Manifest)) File.Delete(Manifest);
        if(Directory.Exists(Reports))Directory.Delete(Reports,true);
    }
    internal static byte[] Receive(byte[] body,string folder,string reports)
    {
        using var json=JsonDocument.Parse(body);var r=json.RootElement;
        var version=r.GetProperty("version").GetString()!;Core.Parse(version);
        var browser=r.GetProperty("browser").GetString();
        if(browser is not ("chrome" or "edge") || !Guid.TryParse(r.GetProperty("profile").GetString(),out var profile))throw new InvalidDataException("Invalid native request.");
        var current=Core.Manifest(folder);
        Core.AtomicJson(Path.Combine(reports,$"{browser}-{profile:D}.json"),new {version,browser,profile=profile.ToString("D"),seen=DateTimeOffset.UtcNow.ToUnixTimeSeconds()});
        var retry=BrowserSetup.Read(Path.Combine(reports,"retry.json"));
        string generation="";
        if(retry.ValueKind==JsonValueKind.Object&&retry.TryGetProperty("version",out var target)&&target.GetString()==current&&retry.TryGetProperty("generation",out var value))generation=value.GetString()??"";
        return JsonSerializer.SerializeToUtf8Bytes(new {version=current,generation});
    }
    internal static int Run(Stream input,Stream output)
    {
        try {
            byte[] header=new byte[4];input.ReadExactly(header);
            var size=BinaryPrimitives.ReadInt32LittleEndian(header);
            if(size<=0||size>4096)return 1;
            byte[] body=new byte[size];input.ReadExactly(body);
            var reply=Receive(body,Core.Extension,Reports);
            BinaryPrimitives.WriteInt32LittleEndian(header,reply.Length);
            output.Write(header);output.Write(reply);output.Flush();return 0;
        }catch{return 1;}
    }
    internal static void RequestRetry(string version,string? reports=null)=>Core.AtomicJson(Path.Combine(reports??Reports,"retry.json"),new {version,generation=Guid.NewGuid().ToString("D")});
    internal static bool Verified(Browser browser,string? version)
    {
        if(version==null||!Directory.Exists(Reports))return false;
        foreach(var file in Directory.EnumerateFiles(Reports,browser.Id+"-*.json"))
            try {using var doc=JsonDocument.Parse(File.ReadAllBytes(file));var r=doc.RootElement;if(r.GetProperty("version").GetString()==version&&r.GetProperty("browser").GetString()==browser.Id)return true;}catch{}
        return false;
    }
}
internal static class Program
{
    static string Self => Environment.ProcessPath!;
    static bool Installed => string.Equals(Self,Core.App,StringComparison.OrdinalIgnoreCase);
    static ProcessStartInfo Command(string file,params string[] args){var p=new ProcessStartInfo(file){UseShellExecute=false};foreach(var a in args)p.ArgumentList.Add(a);return p;}
    static void WaitParent(string id)
    {
        if(!int.TryParse(id,out var pid)||pid<=0||pid==Environment.ProcessId)throw new InvalidDataException("Invalid parent.");
        try{using var parent=Process.GetProcessById(pid);if(!parent.WaitForExit(20000))throw new IOException("Orna is still running.");}catch(ArgumentException){}
    }
    static void InstallApp()
    {
        Directory.CreateDirectory(Core.Root);
        if(!Installed){
            if(File.Exists(Core.App)){
                var current=FileVersionInfo.GetVersionInfo(Core.App).FileVersion;
                if(current!=null && System.Version.Parse(current)>new System.Version(Core.Version+".0"))throw new IOException("Refusing native downgrade.");
            }
            var candidate=Core.App+".new-"+Guid.NewGuid().ToString("N");
            try{File.Copy(Self,candidate);File.Move(candidate,Core.App,true);}finally{if(File.Exists(candidate))File.Delete(candidate);}
        }
        using var key=Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\SwordLabOrna");
        key.SetValue("DisplayName","Orna");key.SetValue("DisplayVersion",Core.Version);key.SetValue("Publisher","SwordLab");key.SetValue("DisplayIcon",Core.App);key.SetValue("UninstallString",$"\"{Core.App}\" --uninstall");key.SetValue("NoModify",1,RegistryValueKind.DWord);
        var programs=Environment.GetFolderPath(Environment.SpecialFolder.Programs);
        Directory.CreateDirectory(programs);
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell")!)!;
        dynamic shortcut=shell.CreateShortcut(Path.Combine(programs,"Orna.lnk"));
        shortcut.TargetPath=Core.App;shortcut.WorkingDirectory=Core.Root;shortcut.Save();
        Native.Register();
    }
    static void Remove(bool files)
    {
        Native.Unregister();
        Registry.CurrentUser.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\SwordLabOrna",false);
        File.Delete(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),"Orna.lnk"));
        if(files&&Directory.Exists(Core.Extension))Directory.Delete(Core.Extension,true);
        if(File.Exists(Core.App))File.Delete(Core.App);
    }
    internal static async Task UpgradeNative(Release release)
    {
        if(Core.Parse(release.version)<=Core.Parse(Core.Version))return;
        var temp=Path.Combine(Path.GetTempPath(),"Orna-update-"+Guid.NewGuid().ToString("N")+".exe");
        try{
            await Core.Download(release,temp);
            Process.Start(Command(temp,"--replace",Environment.ProcessId.ToString(),release.version));
            Application.Exit();
        }catch{if(File.Exists(temp))File.Delete(temp);throw;}
    }
    internal static void StartRemoval(bool files)
    {
        var temp=Path.Combine(Path.GetTempPath(),"Orna-uninstall-"+Guid.NewGuid().ToString("N")+".exe");
        File.Copy(Self,temp);
        Process.Start(Command(temp,"--remove",Environment.ProcessId.ToString(),files?"yes":"no"));
        Application.Exit();
    }
    [STAThread] static int Main(string[] args)
    {
        // Chromium passes the pinned origin as the first argument. This path never initializes WinForms.
        if(args.Length>0&&args[0]==Core.ExtensionOrigin)return Native.Run(Console.OpenStandardInput(),Console.OpenStandardOutput());
        if(args.Length>0&&args[0].StartsWith("chrome-extension:",StringComparison.OrdinalIgnoreCase))return 1;
        ApplicationConfiguration.Initialize();
        if(args is ["--self-test"])return SelfTest.Run();
        try{
            if(args is ["--replace",var parent,var version]){WaitParent(parent);if(version!=Core.Version)throw new IOException("Native update version mismatch.");using(var gate=Lock())InstallApp();Process.Start(Command(Core.App,"--updated"));return 0;}
            if(args is ["--remove",var pid,var files]){WaitParent(pid);using(var gate=Lock())Remove(files=="yes");return 0;}
            // File-based lock serializes installation, upgrade and uninstall UI sessions.
            Directory.CreateDirectory(Core.Root);
            bool launch=false,updated=false;
            using(var installLock=Lock()){
                if(args is ["--uninstall"]){ConfirmRemove();return 0;}
                using var window=new Window(Installed,InstallApp,args is ["--updated"]);
                Application.Run(window);launch=window.LaunchCompanion;updated=window.LaunchUpdated;
            }
            if(launch)Process.Start(updated?Command(Core.App,"--updated"):Command(Core.App));
            return 0;
        }catch(Exception ex){MessageBox.Show(ex.Message,"Orna",MessageBoxButtons.OK,MessageBoxIcon.Error);return 1;}
    }
    static FileStream Lock(){Directory.CreateDirectory(Core.Root);return File.Open(Path.Combine(Core.Root,"installer.lock"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);}
    internal static void ConfirmRemove()
    {
        using var confirm=new Form{Text="Uninstall Orna?",FormBorderStyle=FormBorderStyle.FixedDialog,StartPosition=FormStartPosition.CenterParent,ClientSize=new Size(430,205),MinimizeBox=false,MaximizeBox=false,ShowInTaskbar=false};
        var panel=Ui.Stack(390);panel.Location=new Point(18,14);confirm.Controls.Add(panel);
        panel.Controls.Add(Ui.Label("Uninstall Orna?",14,true,390));
        panel.Controls.Add(Ui.Label("Local reading history and cloud records will not be deleted.",10,false,390));
        var checkbox=new CheckBox{Text="Also remove browser extension files",AutoSize=true,Checked=false};panel.Controls.Add(checkbox);
        panel.Controls.Add(Ui.Label("Removing the extension separately in your browser may delete local reading records.",9,false,390));
        var row=Ui.Row();var cancel=Ui.Button("Cancel",178);cancel.DialogResult=DialogResult.Cancel;row.Controls.Add(cancel);var remove=Ui.Button("Uninstall",178);remove.DialogResult=DialogResult.OK;row.Controls.Add(remove);panel.Controls.Add(row);
        confirm.AcceptButton=confirm.CancelButton=cancel;
        if(confirm.ShowDialog()==DialogResult.OK)StartRemoval(checkbox.Checked);
    }
}
