using System.Diagnostics;
namespace Orna;
internal enum InstallIntent { Install, Update, Open, Newer, Repair, Blocked }
internal static class InstallerState
{
    internal static string? InstalledAppVersion()
    {
        if(!File.Exists(Core.App))return null;
        var file=FileVersionInfo.GetVersionInfo(Core.App);
        return $"{file.FileMajorPart}.{file.FileMinorPart}.{file.FileBuildPart}";
    }
    internal static InstallIntent Intent(string incoming,string? installed,bool extension)
    {
        if(installed==null)return InstallIntent.Install;
        var order=Core.Parse(incoming).CompareTo(Core.Parse(installed));
        if(order<0)return extension?InstallIntent.Newer:InstallIntent.Blocked;
        if(!extension)return InstallIntent.Repair;
        return order>0?InstallIntent.Update:InstallIntent.Open;
    }
    internal static (string heading,string action,string secondary) Labels(InstallIntent intent)=>intent switch
    {
        InstallIntent.Install=>("Install Orna","Install","Cancel"),
        InstallIntent.Update=>("Update Orna","Update","Cancel"),
        InstallIntent.Open=>("Orna is installed","Open Orna","Done"),
        InstallIntent.Newer=>("Newer version installed","Open Orna","Done"),
        InstallIntent.Repair=>("Repair Orna","Repair","Cancel"),
        _=>("Newer version installed","Install","Cancel")
    };
}
