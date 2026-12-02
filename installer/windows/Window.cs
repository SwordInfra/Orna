using System.Diagnostics;
using System.Reflection;

namespace Orna;
internal static class Ui
{
    internal static readonly Color Purple=Color.FromArgb(117,65,187);
    internal static FlowLayoutPanel Stack(int width=400)=>new(){FlowDirection=FlowDirection.TopDown,WrapContents=false,AutoSize=true,AutoSizeMode=AutoSizeMode.GrowAndShrink,Width=width,Margin=new Padding(0)};
    internal static Label Label(string text,int size=10,bool bold=false,int width=380,bool center=false)=>new(){Text=text,AutoSize=true,MaximumSize=new Size(width,0),MinimumSize=center?new Size(width,0):Size.Empty,TextAlign=center?ContentAlignment.MiddleCenter:ContentAlignment.MiddleLeft,Font=new Font("Segoe UI",size,bold?FontStyle.Bold:FontStyle.Regular),Margin=new Padding(0,3,0,5)};
    internal static Button Button(string text,int width=380,bool primary=false)=>new(){Text=text,Width=width,Height=primary?38:32,Margin=new Padding(0,3,0,3),FlatStyle=primary?FlatStyle.Flat:FlatStyle.System,BackColor=primary?Purple:SystemColors.Control,ForeColor=primary?Color.White:SystemColors.ControlText};
    internal static PictureBox Icon(string key,int size)
    {
        using var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream(key)!;
        using var original=Image.FromStream(stream);
        var pic=new PictureBox{Image=new Bitmap(original),Size=new Size(size,size),SizeMode=PictureBoxSizeMode.Zoom,Margin=new Padding(0,0,0,8)};
        pic.Disposed+=(_,_)=>pic.Image?.Dispose();
        return pic;
    }
    internal static FlowLayoutPanel Row()=>new(){AutoSize=true,FlowDirection=FlowDirection.LeftToRight,WrapContents=false,Margin=new Padding(0,2,0,4)};
    internal static FlowLayoutPanel Card(int width=400)=>new(){FlowDirection=FlowDirection.TopDown,WrapContents=false,AutoSize=true,AutoSizeMode=AutoSizeMode.GrowAndShrink,Width=width,Padding=new Padding(10),Margin=new Padding(0,0,0,10),BorderStyle=BorderStyle.FixedSingle};
    internal static FlowLayoutPanel Scroller(Form f)
    {
        var scroll=new Panel{Dock=DockStyle.Fill,AutoScroll=true};
        var root=Stack();root.Location=new Point(18,14);scroll.Controls.Add(root);f.Controls.Add(scroll);
        f.AutoScaleMode=AutoScaleMode.Dpi;f.StartPosition=FormStartPosition.CenterScreen;
        f.Font=new Font("Segoe UI",10);
        try{f.Icon=System.Drawing.Icon.ExtractAssociatedIcon(Environment.ProcessPath!);}catch{}
        f.ClientSize=new Size(455,520);f.MinimumSize=new Size(450,360);
        return root;
    }
    internal static void Footer(FlowLayoutPanel root)
    {
        var mark=new StudioWordmark{Width=400,Height=34,Margin=new Padding(0,3,0,8)};
        root.Controls.Add(mark);
    }
    internal static PictureBox BrowserIcon(Browser browser)
    {
        var pic=new PictureBox{Size=new Size(28,28),SizeMode=PictureBoxSizeMode.Zoom,Margin=new Padding(3,4,7,0)};
        try{using var icon=System.Drawing.Icon.ExtractAssociatedIcon(browser.Executable()!);pic.Image=icon?.ToBitmap();}catch{}
        return pic;
    }
}
internal sealed class Window : Form
{
    readonly bool companion;readonly Action installApp;
    readonly InstallIntent? fixtureIntent;
    readonly Func<bool>? fixtureNeedsSetup;
    readonly Func<DialogResult>? fixtureSetup;
    readonly FlowLayoutPanel root;
    readonly Label status=Ui.Label("",12,true), detail=Ui.Label(""), versions=Ui.Label("");
    readonly Button action=Ui.Button("Check for updates",380,true), advanced=Ui.Button("▸ Advanced");
    readonly ProgressBar progress=new(){Width=380,Height=12,Style=ProgressBarStyle.Marquee,Visible=false};
    readonly FlowLayoutPanel advancedItems=Ui.Stack(380);
    readonly Dictionary<Browser,(Label label,Button button)> rows=new();
    readonly System.Windows.Forms.Timer timer=new(){Interval=1500};
    List<Release> releases=[];
    bool busy, retry, handoff, complete;
    bool needsSetup;
    InstallIntent intent;
    Button? cancel;
    Label? installerHeading,installerSubtitle,installerExtension;
    internal bool LaunchUpdated {get;private set;}
    string? activation;
    DateTime activationStarted;
    internal bool LaunchCompanion {get;private set;}
    internal Window(bool installed,Action install,bool updated=false,bool smoke=false,InstallIntent? fixtureIntent=null,Func<bool>? fixtureNeedsSetup=null,Func<DialogResult>? fixtureSetup=null)
    {
        companion=installed;installApp=install;
        this.fixtureIntent=fixtureIntent;this.fixtureNeedsSetup=fixtureNeedsSetup;this.fixtureSetup=fixtureSetup;
        Text=installed?"Orna":"Orna Installer";root=Ui.Scroller(this);
        if(installed)BuildCompanion();else BuildInstaller(smoke);
        timer.Tick+=(_,_)=>RefreshBrowsers();
        FormClosed+=(_,_)=>timer.Dispose();
        FormClosing+=(_,e)=>{if(busy&&!handoff&&activation==null)e.Cancel=true;};
        if(installed&&!smoke)Shown+=async(_,_)=>{timer.Start();if(updated)WaitActivation();else await UpdateAction();};
    }
    void BuildInstaller(bool smoke)
    {
        ClientSize=new Size(455,410);
        var icon=Ui.Icon("OrnaIcon",72);icon.Margin=new Padding(164,0,0,8);root.Controls.Add(icon);
        intent=fixtureIntent??InstallerState.Intent(Core.Version,InstallerState.InstalledAppVersion(),Core.Installed()!=null);
        needsSetup=NeedsBrowserSetup();
        installerHeading=Ui.Label("",23,true,400,true);root.Controls.Add(installerHeading);
        installerSubtitle=Ui.Label("",10,false,400,true);root.Controls.Add(installerSubtitle);
        var card=Ui.Card();
        installerExtension=Ui.Label("Extension  ·  "+(Core.Installed()??"Latest available"));card.Controls.Add(installerExtension);
        card.Controls.Add(Ui.Label("Install to  ·  Your Windows account"));
        root.Controls.Add(card);
        root.Controls.Add(status);root.Controls.Add(progress);
        action.Width=400;root.Controls.Add(action);
        action.Click+=async(_,_)=>await InitialInstall();
        cancel=Ui.Button("Cancel",400);cancel.Click+=(_,_)=>Close();root.Controls.Add(cancel);
        CancelButton=cancel;AcceptButton=action;
        Ui.Footer(root);RefreshInstaller();
        if(!smoke)Shown+=async(_,_)=>{try{var release=await Core.Feed("extension");if(!IsDisposed&&!busy&&!complete&&(intent is InstallIntent.Install or InstallIntent.Update or InstallIntent.Repair))installerExtension.Text="Extension  ·  "+release.version;}catch{}};
    }
    void RefreshInstaller()
    {
        if(complete){installerHeading!.Text=needsSetup?"Set up your browsers":"Orna is installed";installerSubtitle!.Text=needsSetup?"Orna files are installed. Complete browser setup.":"Orna files are installed on your PC.";action.Text=InstallerState.NextAction(intent,needsSetup,true);cancel!.Text=needsSetup?"Cancel":"Done";installerExtension!.Text="Extension  ·  "+(Core.Installed()??"Installed");return;}
        var labels=InstallerState.Labels(intent);
        installerHeading!.Text=labels.heading;action.Text=InstallerState.NextAction(intent,needsSetup,false);cancel!.Text=needsSetup&&(intent is InstallIntent.Open or InstallIntent.Newer)?"Cancel":labels.secondary;
        installerSubtitle!.Text=intent==InstallIntent.Update?InstallerState.InstalledAppVersion()+" → "+Core.Version+" (installer)":intent==InstallIntent.Newer?"Installed "+InstallerState.InstalledAppVersion():"A simple yet powerful browser-native reader.";
        action.Enabled=intent!=InstallIntent.Blocked;
        if(needsSetup&&(intent is InstallIntent.Open or InstallIntent.Newer))status.Text="Browser setup is not complete.";
        if(intent==InstallIntent.Blocked)status.Text="Download the latest installer to continue.";
    }
    void OpenCompanion(bool updated=false){LaunchCompanion=true;LaunchUpdated=updated;Close();}
    async Task InitialInstall()
    {
        if(busy)return;
        if(complete||(intent is InstallIntent.Open or InstallIntent.Newer)){
            try{
                // A previously installed app can have lost its native-host registration.
                if(fixtureSetup==null)Native.Register();
                needsSetup=NeedsBrowserSetup();
                if(needsSetup)PresentSetup();else OpenCompanion(LaunchUpdated);
            }catch(Exception e){status.Text="Could not start browser setup: "+e.Message;}
            return;
        }
        if(intent==InstallIntent.Blocked)return;
        SetBusy(true);status.Text="Installing Orna…";
        try{
            var configure=intent is InstallIntent.Install or InstallIntent.Repair;
            if(configure){var ext=await Core.Feed("extension");var disk=Core.Installed();if(disk==null||Core.Parse(ext.version)>Core.Parse(disk))await Core.InstallExtension(ext);}
            installApp();complete=true;LaunchUpdated=!configure;SetBusy(false);status.Text="";
            needsSetup=NeedsBrowserSetup();RefreshInstaller();
            if(needsSetup)PresentSetup();
        }catch(Exception e){status.Text="Installation failed";MessageBox.Show(this,e.Message,"Orna",MessageBoxButtons.OK,MessageBoxIcon.Error);SetBusy(false);}
    }
    bool NeedsBrowserSetup()=>fixtureNeedsSetup?.Invoke()??InstallerState.NeedsSetup(Browser.All.Where(b=>b.Executable()!=null).Select(b=>BrowserSetup.Inspect(b,Core.Extension,BrowserSetup.Running(b)).Verified));
    void PresentSetup()
    {
        // Keep the main message loop and owner alive throughout modal setup.
        DialogResult result;
        if(fixtureSetup!=null)result=fixtureSetup();
        else{
            using var setup=new SetupWizard();setup.StartPosition=FormStartPosition.CenterScreen;
            result=setup.ShowDialog(this);
        }
        if(result==DialogResult.OK||result==DialogResult.Retry)OpenCompanion(LaunchUpdated);
        else Close();
    }
    void BuildCompanion()
    {
        ClientSize=new Size(455,490);
        var header=Ui.Row();header.Controls.Add(Ui.Icon("OrnaIcon",54));
        var title=Ui.Stack(325);title.Controls.Add(Ui.Label("Orna",23,true,325));title.Controls.Add(versions);header.Controls.Add(title);root.Controls.Add(header);
        root.Controls.Add(Ui.Label("Software Update",11,true));
        var update=Ui.Card();update.Controls.Add(status);update.Controls.Add(detail);update.Controls.Add(action);update.Controls.Add(progress);root.Controls.Add(update);
        status.Text="Checking for updates…";action.Click+=async(_,_)=>await UpdateAction();
        root.Controls.Add(Ui.Label("Browsers",11,true));
        var browsers=Ui.Card();
        foreach(var b in Browser.All.Where(b=>b.Executable()!=null))
        {
            var row=Ui.Row();row.Controls.Add(Ui.BrowserIcon(b));
            var labels=Ui.Stack(240);labels.MinimumSize=new Size(230,0);
            labels.Controls.Add(Ui.Label(b.Name,10,true,230));var label=Ui.Label("Checking status…",9,false,230);labels.Controls.Add(label);row.Controls.Add(labels);
            var button=Ui.Button("Set up",105);button.Click+=(_,_)=>Manage(b);row.Controls.Add(button);browsers.Controls.Add(row);rows.Add(b,(label,button));
        }
        if(rows.Count==0)browsers.Controls.Add(Ui.Label("Install Chrome or Edge to use Orna."));
        root.Controls.Add(browsers);
        var card=Ui.Card();card.Controls.Add(advanced);advancedItems.Visible=false;var remove=Ui.Button("Uninstall…",120);remove.Click+=(_,_)=>{if(busy)return;handoff=true;Program.ConfirmRemove();handoff=false;};
        var uninstallRow=Ui.Row();var text=Ui.Stack(250);text.MinimumSize=new Size(245,0);text.Controls.Add(Ui.Label("Uninstall Orna",10,true,245));text.Controls.Add(Ui.Label("Remove Orna from this PC.",9,false,245));uninstallRow.Controls.Add(text);uninstallRow.Controls.Add(remove);advancedItems.Controls.Add(uninstallRow);
        card.Controls.Add(advancedItems);advanced.Click+=(_,_)=>{advancedItems.Visible=!advancedItems.Visible;advanced.Text=advancedItems.Visible?"▾ Advanced":"▸ Advanced";};root.Controls.Add(card);
        Ui.Footer(root);RefreshBrowsers();
    }
    void SetBusy(bool value)
    {
        busy=value;action.Visible=!value;progress.Visible=value;advanced.Enabled=!value;if(cancel!=null)cancel.Enabled=!value;
        foreach(var row in rows.Values)row.button.Enabled=!value||activation!=null;
    }
    void SetStatus(string title,string message="",bool success=false,bool error=false)
    {status.Text=title;status.ForeColor=error?Color.Firebrick:success?Color.SeaGreen:SystemColors.ControlText;detail.Text=message;}
    void RefreshBrowsers()
    {
        var disk=Core.Installed();versions.Text="Extension "+(disk??"not installed")+" · App "+Core.Version;
        bool waiting=false,pending=false;int registered=0;
        foreach(var (browser,row) in rows)
        {
            var state=BrowserSetup.Inspect(browser,Core.Extension,BrowserSetup.Running(browser));
            row.label.Text=state.Summary;row.label.ForeColor=state.Verified&&state.Running?Color.SeaGreen:SystemColors.ControlText;row.button.Text=state.Action;
            if(state.Registration==Registration.Installed){registered++;if(state.Running&&(!state.Verified||BrowserSetup.Reports(browser,Native.Reports).Any(r=>DateTimeOffset.UtcNow.ToUnixTimeSeconds()-r.seen<90&&r.version!=disk)))waiting=true;else if(!state.Running)pending=true;}
        }
        if(activation==null)return;
        if(waiting&&(DateTime.UtcNow-activationStarted).TotalSeconds<200){SetStatus("Activating update…","Waiting for browser version confirmation.");return;}
        var target=activation;activation=null;retry=waiting;action.Text=waiting?"Retry activation":"Check for updates";SetBusy(false);
        if(waiting)SetStatus("Activation not confirmed","Open Activate if the browser still shows an old version.");
        else if(registered==0)SetStatus("Update installed","Set up a browser to start using Orna.");
        else if(pending)SetStatus("Update installed","Version "+target+" will activate on next launch.");
        else SetStatus("Update complete","Orna "+target+" is active.",true);
    }
    void WaitActivation()
    {
        activation=Core.Installed();if(activation==null)return;
        activationStarted=DateTime.UtcNow;retry=false;SetBusy(true);RefreshBrowsers();
    }
    async Task UpdateAction()
    {
        if(busy)return;SetBusy(true);
        try{
            if(retry){Native.RequestRetry(Core.Installed()??throw new IOException("Extension missing."));WaitActivation();return;}
            if(releases.Count==0){
                SetStatus("Checking for updates…");
                var feeds=await Task.WhenAll(Core.Feed("extension"),Core.Feed("windows-installer"));
                var disk=Core.Installed();releases=feeds.Where(r=>r.kind=="extension"?(disk==null||Core.Parse(r.version)>Core.Parse(disk)):Core.Parse(r.version)>Core.Parse(Core.Version)).ToList();
                action.Text=releases.Count>0?"Update now":"Check for updates";
                if(releases.Count==0)SetStatus("You're up to date","You have the latest version of Orna.",true);
                else SetStatus(string.Join(" · ",releases.Select(r=>(r.kind=="extension"?"Extension ":"App ")+r.version))+" available","Download and install the latest version.");
            }else{
                SetStatus("Downloading and installing…");
                var ext=releases.FirstOrDefault(r=>r.kind=="extension");var app=releases.FirstOrDefault(r=>r.kind=="windows-installer");
                if(ext!=null)await Core.InstallExtension(ext);
                releases=[];action.Text="Check for updates";
                if(app!=null){handoff=true;await Program.UpgradeNative(app);}
                else WaitActivation();
            }
        }catch(Exception e){handoff=false;releases=[];retry=false;action.Text="Check for updates";SetStatus("Update failed",e.Message,error:true);}
        finally{if(activation==null&&!IsDisposed)SetBusy(false);}
    }
    void Manage(Browser browser)
    {
        try{
            var state=BrowserSetup.Inspect(browser,Core.Extension,BrowserSetup.Running(browser));
            if(state.Verified){browser.Open();return;}
            if(Core.Installed()==null){SetStatus("Extension missing","Use Software Update to install the latest extension.",error:true);return;}
            using var wizard=new SetupWizard(browser);wizard.ShowDialog(this);RefreshBrowsers();
        }catch(Exception e){SetStatus("Could not open "+browser.Name,e.Message,error:true);}
    }
}
