using System.Collections.Specialized;
using System.Diagnostics;

namespace Orna;
internal sealed class SetupWizard : Form
{
    readonly FlowLayoutPanel root;
    readonly Browser[] available;
    readonly HashSet<Browser> selected;
    readonly Dictionary<Browser,BrowserStatus> states=new();
    readonly System.Windows.Forms.Timer timer=new(){Interval=1500};
    Browser? expanded;
    string? autoOpened,renderedStage;
    bool fallback,dragging,rendering;
    readonly Func<Browser,BrowserStatus> inspect;
    readonly Action<Browser,string?> openBrowser;
    readonly string extensionFolder;
    internal Button? FinishButton {get;private set;}
    internal Browser? Expanded => expanded;
    internal SetupWizard(Browser? preferred=null,Browser[]? browsers=null,Func<Browser,BrowserStatus>? inspectState=null,Action<Browser,string?>? open=null,string? folder=null)
    {
        Text="Orna Installer";root=Ui.Scroller(this);ClientSize=new Size(455,690);
        var screen=Screen.FromControl(this).WorkingArea;Height=Math.Min(Height,screen.Height-35);
        TopMost=true;
        available=browsers??Browser.All.Where(b=>b.Executable()!=null).ToArray();
        extensionFolder=folder??Core.Extension;
        inspect=inspectState??(b=>BrowserSetup.Inspect(b,extensionFolder,BrowserSetup.Running(b)));
        openBrowser=open??((b,profile)=>b.Open(profile));
        selected=preferred!=null&&available.Contains(preferred)?[preferred]:new(available);
        expanded=preferred!=null&&available.Contains(preferred)?preferred:available.FirstOrDefault();
        Shown+=(_,_)=>{RefreshState(true);timer.Start();};
        timer.Tick+=(_,_)=>RefreshState();
        FormClosed+=(_,_)=>timer.Dispose();
    }
    internal void RefreshState(bool force=false)
    {
        if(dragging||rendering||IsDisposed)return;
        bool changed=force;
        foreach(var b in available)
        {
            var next=inspect(b);
            if(!states.TryGetValue(b,out var prev)||next!=prev){states[b]=next;changed=true;}
        }
        if(expanded!=null&&states.TryGetValue(expanded,out var active)&&active.Verified)
        {
            var pending=available.FirstOrDefault(b=>selected.Contains(b)&&!states[b].Verified);
            if(pending!=null&&expanded!=pending){expanded=pending;fallback=false;autoOpened=null;changed=true;}
        }
        var dragStep=expanded!=null&&selected.Contains(expanded)&&states[expanded].Stage==1?expanded.Id+":"+states[expanded].Profile:null;
        if(dragStep==null){autoOpened=null;fallback=false;}
        var stageKey=expanded!=null&&states.TryGetValue(expanded,out var current)?expanded.Id+":"+current.Profile+":"+current.Stage:null;
        var resetScroll=stageKey!=renderedStage;renderedStage=stageKey;
        if(changed)Render(resetScroll);
        if(expanded!=null&&selected.Contains(expanded)&&states[expanded].Stage==1)
        {
            var key=expanded.Id+":"+states[expanded].Profile;
            if(autoOpened!=key){autoOpened=key;Open(expanded);}
        }
    }
    void Open(Browser b){try{
        states.TryGetValue(b,out var s);
        var area=Screen.FromControl(this).WorkingArea;
        // Leave the illustrated Developer mode toggle uncovered.
        Location=new Point(s?.Stage==0&&b.Id=="edge"?Math.Max(area.Left,area.Right-Width-16):area.Left+16,Math.Max(area.Top+8,Math.Min(Top,area.Bottom-Height)));
        openBrowser(b,s?.Profile);
    }catch(Exception ex){MessageBox.Show(this,ex.Message,"Orna",MessageBoxButtons.OK,MessageBoxIcon.Warning);}}
    void AddButton(FlowLayoutPanel target,string text,Action click,int width=370,bool primary=false)
    {var b=Ui.Button(text,width,primary);b.Click+=(_,_)=>click();target.Controls.Add(b);}
    void Render(bool resetScroll=false)
    {
        rendering=true;
        try{
            var scroll=(Panel)root.Parent!;var position=resetScroll?0:-scroll.AutoScrollPosition.Y;
            root.SuspendLayout();
            foreach(Control child in root.Controls.Cast<Control>().ToArray()){root.Controls.Remove(child);child.Dispose();}
            bool ready=BrowserSetup.AllReady(selected,states);
            var icon=Ui.Icon("OrnaIcon",48);icon.Margin=new Padding(176,0,0,8);root.Controls.Add(icon);
            root.Controls.Add(Ui.Label(ready?"You're all set!":"Set up your browsers",21,true,400,true));
            root.Controls.Add(Ui.Label(ready?"Your selected browsers are ready to use.":"Select the browsers you want to use with Orna.",10,false,400,true));
            Control? activeGuide=null;
            foreach(var b in available)
            {
                var state=states[b];var card=Ui.Card();var row=Ui.Row();
                var check=new CheckBox{Checked=selected.Contains(b),AutoSize=true,Margin=new Padding(0,12,3,0),AccessibleName="Install in "+b.Name};
                check.CheckedChanged+=(_,_)=>{if(rendering)return;if(check.Checked){selected.Add(b);expanded=b;}else{selected.Remove(b);if(expanded==b)expanded=available.FirstOrDefault(x=>selected.Contains(x));}fallback=false;autoOpened=null;RefreshState(true);};
                row.Controls.Add(check);row.Controls.Add(Ui.BrowserIcon(b));
                var info=Ui.Stack(260);info.MinimumSize=new Size(255,0);info.Controls.Add(Ui.Label(b.Name,10,true,250));
                var summary=Ui.Label(state.Verified?(state.Running?"Ready to use":"Ready · Last verified"):selected.Contains(b)?state.Stage+" of 3 steps completed":"Not selected",9,false,250);
                summary.ForeColor=state.Verified?Color.SeaGreen:Ui.Purple;info.Controls.Add(summary);row.Controls.Add(info);
                var expand=Ui.Button(expanded==b&&!ready?"▴":"▾",38);expand.Enabled=selected.Contains(b)&&!ready;expand.AccessibleName="Expand "+b.Name;expand.Click+=(_,_)=>{expanded=expanded==b?null:b;fallback=false;autoOpened=null;RefreshState(true);};row.Controls.Add(expand);card.Controls.Add(row);
                if(expanded==b&&selected.Contains(b)&&!ready)
                {
                    card.Controls.Add(Ui.Label("Profile: "+state.Profile,9));
                    string[] steps=["Enable Developer mode","Install Orna extension","Verify installation"];
                    for(int i=0;i<3;i++){
                        var line=Ui.Label((i<state.Stage?"✓  ":i==state.Stage?"●  ":"○  ")+steps[i]+(i<state.Stage?"  ·  "+(i==0&&state.Developer!=Developer.Enabled?"Not needed":new[]{"Enabled","Installed","Verified"}[i]):i==state.Stage?"  ·  In progress":"  ·  Pending"),10,i==state.Stage);
                        if(i<state.Stage)line.ForeColor=Color.SeaGreen;card.Controls.Add(line);
                        if(i!=state.Stage)continue;
                        if(i==0)activeGuide=DeveloperGuide(card,b);
                        else if(i==1)activeGuide=DragGuide(card,b);
                        else{
                            var verify=Guide();verify.Controls.Add(Ui.Label("Verifying installation…",12,true,350));
                            verify.Controls.Add(Waiting("Waiting for Orna to confirm its running version."));
                            verify.Controls.Add(Ui.Label("Enable or reload Orna in Extensions if needed.",9,false,350));
                            AddButton(verify,"Open Extensions",()=>Open(b),350);
                            card.Controls.Add(verify);activeGuide=verify;
                        }
                    }
                }
                root.Controls.Add(card);
            }
            if(available.Length==0)root.Controls.Add(Ui.Label("Install Chrome or Edge first. You can set up Orna later.",10,false,400,true));
            root.Controls.Add(Ui.Label("Setup progress   "+selected.Count(b=>states[b].Verified)+" / "+selected.Count+" browsers"));
            root.Controls.Add(new ProgressBar{Width=400,Height=10,Maximum=Math.Max(1,selected.Count),Value=selected.Count(b=>states[b].Verified)});
            var done=Ui.Button("Open Orna",400,true);FinishButton=done;done.Enabled=ready;done.Click+=(_,_)=>{
                // Re-read real state before accepting, not a stale button state.
                if(!BrowserSetup.AllReady(selected,selected.ToDictionary(b=>b,b=>inspect(b)))){RefreshState(true);return;}
                DialogResult=DialogResult.OK;Close();
            };root.Controls.Add(done);
            if(!ready)AddButton(root,"Set up later",()=>{DialogResult=DialogResult.Retry;Close();},400);
            Ui.Footer(root);
            root.ResumeLayout(true);
            if(resetScroll&&activeGuide!=null){scroll.AutoScrollPosition=Point.Empty;scroll.ScrollControlIntoView(activeGuide);}
            else scroll.AutoScrollPosition=new Point(0,Math.Max(0,position));
        }finally{rendering=false;}
    }
    static FlowLayoutPanel Guide()=>new(){FlowDirection=FlowDirection.TopDown,WrapContents=false,AutoSize=true,AutoSizeMode=AutoSizeMode.GrowAndShrink,Padding=new Padding(8),Margin=new Padding(0,0,0,6),BackColor=Color.FromArgb(248,244,253),ForeColor=Color.FromArgb(48,36,63)};
    static FlowLayoutPanel Waiting(string text)
    {
        var row=Ui.Row();
        row.Controls.Add(new ProgressBar{Width=26,Height=12,Style=ProgressBarStyle.Marquee,MarqueeAnimationSpeed=35,Margin=new Padding(0,4,5,0)});
        var label=Ui.Label(text,9,false,318);label.ForeColor=Ui.Purple;row.Controls.Add(label);
        return row;
    }
    FlowLayoutPanel DeveloperGuide(FlowLayoutPanel card,Browser b)
    {
        var guide=Guide();
        var title=Ui.Label("Turn on Developer mode",13,true,350);title.ForeColor=Ui.Purple;guide.Controls.Add(title);
        guide.Controls.Add(Ui.Label("1. Open "+b.ShortName+" Extensions.",10,false,350));
        var image=Ui.Icon("developer-"+b.Id,350);image.Height=196;image.AccessibleName=b.Id=="chrome"?"Chrome Extensions: Developer mode switch in the top-right corner.":"Edge Extensions: Developer mode switch in the left sidebar.";
        guide.Controls.Add(image);
        guide.Controls.Add(Ui.Label("2. Turn on Developer mode "+(b.Id=="chrome"?"in the top-right corner.":"in the left sidebar."),10,false,350));
        AddButton(guide,"Open "+b.ShortName+" Extensions",()=>Open(b),350,true);
        guide.Controls.Add(Waiting("Waiting for Developer mode to be enabled…"));
        card.Controls.Add(guide);return guide;
    }
    internal static DataObject FolderDragData(string folder)
    {
        var data=new DataObject();data.SetFileDropList(new StringCollection{folder});return data;
    }
    FlowLayoutPanel DragGuide(FlowLayoutPanel card,Browser b)
    {
        var guide=Guide();
        var title=Ui.Label("Drag & drop to install",13,true,350,true);title.ForeColor=Ui.Purple;guide.Controls.Add(title);
        var row=Ui.Row();
        var source=Ui.Icon("drag-folder",112);source.Height=123;source.Cursor=Cursors.Hand;source.AccessibleName="Drag Orna extension folder";source.Margin=new Padding(0,0,4,0);
        Point start=Point.Empty;bool armed=false;
        source.MouseDown+=(_,e)=>{if(e.Button==MouseButtons.Left){start=e.Location;armed=true;source.Capture=true;}};
        source.MouseUp+=(_,_)=>{armed=false;source.Capture=false;};
        source.MouseMove+=(_,e)=>{
            if(!armed||e.Button!=MouseButtons.Left||dragging||Math.Abs(e.X-start.X)+Math.Abs(e.Y-start.Y)<8)return;
            if(!Directory.Exists(extensionFolder))return;
            armed=false;dragging=true;source.Capture=false;
            try{source.DoDragDrop(FolderDragData(extensionFolder),DragDropEffects.Copy);}
            finally{dragging=false;if(!IsDisposed)BeginInvoke(new Action(()=>RefreshState()));}
        };
        row.Controls.Add(source);
        var illustration=Ui.Icon("drag-"+b.Id,220);illustration.Height=125;illustration.AccessibleName="Illustration: drop the folder in the actual "+b.Name+" Extensions window.";illustration.Margin=new Padding(0);row.Controls.Add(illustration);guide.Controls.Add(row);
        guide.Controls.Add(Ui.Label("Drag the folder into the actual browser window.",10,true,350,true));
        AddButton(guide,"Open "+b.ShortName+" Extensions",()=>Open(b),350,true);
        guide.Controls.Add(Waiting("Waiting for you to drop the folder…"));
        card.Controls.Add(guide);
        AddButton(card,(fallback?"▾ ":"▸ ")+"Can't drag? Install using Load unpacked",()=>{fallback=!fallback;Render();});
        if(fallback){
            card.Controls.Add(Ui.Label("In Extensions, click Load unpacked, paste the folder path into the folder chooser and select it.",9));
            var buttons=Ui.Row();AddButton(buttons,"Copy folder path",()=>Clipboard.SetText(extensionFolder),180);AddButton(buttons,"Show in Explorer",()=>Process.Start(new ProcessStartInfo(extensionFolder){UseShellExecute=true}),180);card.Controls.Add(buttons);
        }
        return guide;
    }
}
